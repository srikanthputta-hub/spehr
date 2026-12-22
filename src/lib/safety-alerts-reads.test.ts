/** Rule 1 takes its sets from the published catalogue, so it has to say itself that it read them. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeDb, type Row } from "./test-support/fake-supabase";

const h = vi.hoisted(() => ({
  db: null as null | ReturnType<typeof import("./test-support/fake-supabase").makeFakeDb>,
  rpc: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (t: string) => h.db!.from(t), rpc: h.rpc },
}));

const DRUGS = "Penicillin Class Drugs";
const ALLERGENS = "SPEHR Penicillin and Beta Lactam Allergens";
const CONSUMER = "Safety Alerts Engine · Drug-Allergy";
const set = (id: string, name: string, vocabulary: string, code: string): Row => ({
  id,
  name,
  vocabulary,
  type: "extensional",
  status: "published",
  codes: [{ code }],
});
const order = (mrn: string, rxnorm_code: string) => ({
  mrn,
  rxnorm_code,
  rxnorm_display: `drug ${rxnorm_code}`,
});
const reads = () =>
  h.rpc.mock.calls
    .filter(([name, a]) => name === "record_value_set_reads" && a.p_consumer === CONSUMER)
    .map(([, a]) => a.p_ids);

describe("Rule 1 records the value sets it reads", () => {
  beforeEach(() => {
    vi.resetModules(); // the 10-minute memory and the set caches live in the modules
    h.rpc.mockReset().mockResolvedValue({ data: null, error: null });
    const patient = (mrn: string) => ({
      mrn,
      name: mrn,
      status: "Admitted",
      admission_time: "2000-01-01T00:00:00Z",
    });
    const allergy = (mrn: string, substance: string) => ({
      mrn,
      substance,
      substance_rxcui: null,
      substance_snomed: "764146007",
      status: "active",
    });
    h.db = makeFakeDb({
      custom_value_sets: [
        set("vs-drugs", DRUGS, "RxNorm", "723"),
        set("vs-allergens", ALLERGENS, "SNOMED CT", "764146007"),
        set("vs-other", "Anticoagulants", "RxNorm", "11289"),
      ],
      value_set_dependencies: [
        {
          consumer: CONSUMER,
          value_set_id: "vs-drugs",
          lookup_mode: "drug",
          purpose: "penicillin",
        },
        {
          consumer: CONSUMER,
          value_set_id: "vs-allergens",
          lookup_mode: "allergen",
          purpose: "penicillin",
        },
      ],
      value_set_uses: [],
      patients: ["P1", "P2", "P3"].map(patient),
      allergies: [allergy("P1", "Penicillin"), allergy("P2", "Beta blocker unknown")],
      medication_orders: [],
      clinical_safety_alerts: [],
      auto_doc_logs: [],
      terminology_requests: [],
    });
  });

  it("counts the drug set when an order matches it by name, once per 10 minutes", async () => {
    const { runMedicationOrderRules } = await import("./safety-alerts-engine");
    await runMedicationOrderRules(order("P1", "723"));
    expect(h.db!.tables.clinical_safety_alerts[0].family).toContain(`Value Sets: ${DRUGS}`);
    expect(reads()).toEqual([["vs-drugs"]]);
    await runMedicationOrderRules(order("P1", "723"));
    expect(reads()).toHaveLength(1);
  });

  it("counts both bound sets when the coded pair is checked, whether or not it conflicts", async () => {
    const { runMedicationOrderRules } = await import("./safety-alerts-engine");
    await runMedicationOrderRules(order("P2", "11289"));
    expect(h.db!.tables.clinical_safety_alerts).toEqual([]);
    expect(reads()).toEqual([["vs-allergens", "vs-drugs"]]);
  });

  it("counts nothing without an allergy to check, and an unreachable counter changes nothing", async () => {
    const { runMedicationOrderRules } = await import("./safety-alerts-engine");
    await runMedicationOrderRules(order("P3", "723"));
    expect(reads()).toEqual([]);
    h.rpc.mockRejectedValue(new Error("offline"));
    await runMedicationOrderRules(order("P1", "723"));
    expect(h.db!.tables.clinical_safety_alerts).toHaveLength(1);
  });
});
