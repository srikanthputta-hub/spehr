/** Order entry: what the prescriber is warned about before ordering, and what an override records. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeDb } from "./test-support/fake-supabase";

const h = vi.hoisted(() => ({
  db: null as null | ReturnType<typeof import("./test-support/fake-supabase").makeFakeDb>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (t: string) => h.db!.from(t),
    rpc: async () => ({ data: null, error: null }),
    functions: { invoke: async () => ({ data: null, error: { message: "offline" } }) },
  },
}));

const set = (name: string, vocabulary: string, codes: Array<[string, string]>) => ({
  id: name,
  name,
  vocabulary,
  type: "extensional",
  status: "published",
  codes: codes.map(([code, display]) => ({ code, display })),
});
const STROKE = "Acute onset slurred speech and facial droop";
const patient = (over: Record<string, unknown> = {}) => ({
  mrn: "P",
  name: "Pat",
  status: "Admitted",
  chief_complaint: "Cough",
  admission_time: "2026-01-01T00:00:00Z",
  allergies: "NKDA",
  snomed_codes: [],
  ...over,
});
const ANTICOAG = set("Anticoagulants", "RxNorm", [["1364430", "apixaban"]]);
const NSAID = set("NSAIDs", "RxNorm", [["5640", "ibuprofen"]]);
const seed = (over: Record<string, Array<Record<string, unknown>>> = {}) => {
  h.db = makeFakeDb({
    custom_value_sets: [
      set("Penicillin Class Drugs", "RxNorm", [
        ["723", "amoxicillin"],
        ["19711", "amoxicillin / clavulanate"],
      ]),
      ANTICOAG,
      NSAID,
      set("SPEHR Ischemic Stroke", "SNOMED CT", [["422504002", "Ischemic stroke"]]),
    ],
    value_set_dependencies: [ANTICOAG, NSAID].map((s) => ({
      consumer: "Safety Alerts Engine",
      value_set_name: s.name,
      custom_value_sets: s, // PostgREST embeds the bound set
    })),
    value_set_uses: [],
    patients: [patient()],
    allergies: [],
    conditions: [],
    medication_orders: [],
    radiology_orders: [],
    clinical_safety_alerts: [],
    auto_doc_logs: [],
    cds_overrides: [],
    terminology_requests: [],
    terminology_audit: [],
    ...over,
  });
};
const preview = async (name: string, code?: string) =>
  (await import("./safety-alerts-engine")).previewMedicationOrder({ mrn: "P", name, code });
const P = { id: "u", mrn: "P", name: "Pat", facility: "Memorial Hospital", indication: "Cough" };
const MED = { name: "amoxicillin", code: "723", dose: "500 mg", route: "PO", frequency: "TID" };

beforeEach(() => {
  vi.resetModules();
  seed();
});

describe("previewMedicationOrder", () => {
  it("warns on a header-only allergy for an uncoded drug name, and writes nothing", async () => {
    seed({ patients: [patient({ allergies: "Penicillin (Rash, hives)" })] });
    const alerts = await preview("Amoxicillin 500 mg");
    expect(alerts).toMatchObject([
      { ruleKey: "rule1-drug-allergy", triggerCode: "723", allergy_name: "Penicillin" },
    ]);
    expect(h.db!.tables.clinical_safety_alerts).toEqual([]);
    expect(h.db!.tables.auto_doc_logs).toEqual([]);
    expect(h.db!.tables.terminology_requests).toEqual([]);
  });

  it("ignores a refuted allergy and an unrelated drug", async () => {
    seed({
      patients: [patient({ allergies: "Penicillin (Rash)" })],
      allergies: [{ mrn: "P", substance: "Penicillin", status: "inactive" }],
    });
    expect(await preview("amoxicillin", "723")).toEqual([]);
    expect(await preview("Metoprolol")).toEqual([]);
  });

  it("warns again even if the alert already fired, and on an interaction", async () => {
    seed({
      medication_orders: [
        {
          patient_mrn: "P",
          rxnorm_code: "1364430",
          medication_name: "Apixaban",
          status: "Administered",
        },
      ],
      clinical_safety_alerts: [
        { mrn: "P", family: "[rule2-anticoag-bleed:5640]", created_at: "2026-06-01" },
      ],
    });
    expect((await preview("ibuprofen")).map((a) => a.ruleKey)).toEqual(["rule2-anticoag-bleed"]);
  });

  it("stops an antithrombotic in an acute stroke until a clean head CT", async () => {
    const ct = (impression: string) => ({
      patient_mrn: "P",
      exam_type: "CT Head",
      modality: "CT",
      body_part: "Head",
      status: "Reported",
      impression,
      ordered_at: "2026-01-01T00:05:00Z",
      resulted_at: "2026-01-01T00:10:00Z",
    });
    const patients = [patient({ chief_complaint: STROKE })];
    seed({ patients });
    expect((await preview("Aspirin", "1191"))[0].message).toContain("before head CT");
    seed({ patients, radiology_orders: [ct("Infarct. No hemorrhage.")] });
    expect(await preview("Aspirin", "1191")).toEqual([]);
    seed({ patients, radiology_orders: [ct("Acute basal ganglia hemorrhage.")] });
    expect((await preview("Aspirin", "1191"))[0].message).toContain("contraindicated");
    seed({ patients: [patient({ chief_complaint: `Post-discharge follow-up for ${STROKE}` })] });
    expect(await preview("Aspirin", "1191")).toEqual([]);
  });

  it("says so when it could not check", async () => {
    seed({ custom_value_sets: [] });
    await expect(preview("amoxicillin")).rejects.toThrow("could not be read");
  });
});

describe("placeMedicationOrder", () => {
  const opts = { clinician: "Dr. Real", status: "Ordered" as const, orderedBy: "Human" };

  it("refuses to pass an alert without a reason, and records the override against the order", async () => {
    seed({ patients: [patient({ allergies: "Penicillin" })] });
    const alerts = await preview("amoxicillin", "723");
    const { placeMedicationOrder } = await import("./order-placement");
    await expect(
      placeMedicationOrder(P, MED, { ...opts, alerts, overrideReason: "  " }),
    ).rejects.toThrow("reason is required");
    expect(h.db!.tables.medication_orders).toEqual([]);

    expect(
      await placeMedicationOrder(P, MED, { ...opts, alerts, overrideReason: "Desensitised" }),
    ).toMatchObject({ status: "Ordered", detailsSaved: true });
    const [o] = h.db!.tables.medication_orders;
    expect(o).toMatchObject({ rxnorm_code: "723", dose: "500 mg", route: "PO", frequency: "TID" });
    expect(h.db!.tables.clinical_safety_alerts).toMatchObject([
      {
        medication_order_id: o.id,
        rule_id: "rule1-drug-allergy",
        status: "Overridden",
        decided_by: "Dr. Real",
        rationale: "Desensitised",
      },
    ]);
    expect(h.db!.writes.map((w) => w.table).slice(0, 2)).toEqual([
      "clinical_safety_alerts",
      "medication_orders",
    ]);
    expect(h.db!.tables.cds_overrides).toHaveLength(1);
  });

  it("places a clear order with no alert rows", async () => {
    const { placeMedicationOrder } = await import("./order-placement");
    await placeMedicationOrder(P, MED, { ...opts, alerts: [] });
    expect(h.db!.tables.medication_orders).toHaveLength(1);
    expect(h.db!.tables.clinical_safety_alerts).toEqual([]);
  });
});

describe("helpers", () => {
  it("never auto-overrides an allergy alert", async () => {
    const { autoDecisionFor } = await import("./safety-alert-resolution");
    expect(autoDecisionFor({ kind: "Drug-Allergy", risk_score: 1 })).toBe("Rejected");
    expect(autoDecisionFor({ kind: "Drug-Drug", risk_score: 1 })).toBe("Overridden");
    expect(autoDecisionFor({ kind: "Drug-Drug", risk_score: 50 })).toBe("Rejected");
  });

  it("offers usual doses, or the listed strength for another form", async () => {
    const { drugDefaults, splitDrugForm } = await import("./drug-defaults");
    expect(splitDrugForm("amoxicillin (Oral Pill)")).toEqual({
      name: "amoxicillin",
      form: "Oral Pill",
    });
    expect(drugDefaults("Amoxicillin", "Oral Pill")).toEqual({
      dose: "500 mg",
      route: "PO",
      frequency: "TID",
    });
    expect(drugDefaults("furosemide", "Oral Pill", ["20 mg Tab"])).toMatchObject({
      dose: "20 mg",
      route: "PO",
    });
    // an unknown drug gets no guess: "Daily" is wrong for methotrexate
    expect(drugDefaults("zzz")).toEqual({ dose: "", route: "", frequency: "" });
  });

  it("turns order set lines into orders", async () => {
    const { ORDER_SETS, orderSetItemLine } = await import("./cds-order-sets");
    const { drugNameOf, ordersForLine } = await import("./order-set-lines");
    const aspirin = {
      kind: "med" as const,
      code: "1191",
      display: "Aspirin once haemorrhage is excluded",
      dose: "325 mg",
    };
    expect(ordersForLine(orderSetItemLine(aspirin), [aspirin])).toEqual([aspirin]);
    expect(drugNameOf(aspirin)).toBe("Aspirin");
    const lines = Object.values(ORDER_SETS).flatMap((s) => s.items);
    expect(lines.filter((l) => ordersForLine(l, []).length > 0)).toHaveLength(13);
    expect(ordersForLine("Cardiology consult", [])).toEqual([]);
    // a coded line is never mistaken for a care task, even when the set no longer lists it
    expect(ordersForLine("Aspirin · 325 mg · PO · once · RxNorm 1191", [])).toEqual([
      { kind: "med", display: "Aspirin", code: "1191", dose: "325 mg", route: "PO" },
    ]);
  });
});
