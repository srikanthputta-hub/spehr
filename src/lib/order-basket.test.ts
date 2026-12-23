/** The order basket: what goes in, what stops it from being signed, and what "Sign all" reports. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeDb, type Row } from "./test-support/fake-supabase";

const h = vi.hoisted(() => ({
  db: null as null | ReturnType<typeof import("./test-support/fake-supabase").makeFakeDb>,
  /** What the database does to an insert: the safety gate's status, or an error. */
  onInsert: null as
    null | ((table: string, row: Record<string, unknown>) => { code: string } | void),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (t: string) => {
      const q = h.db!.from(t);
      const insert = q.insert.bind(q);
      q.insert = (p: Row | Row[]) => {
        const error = h.onInsert?.(t, p as Row);
        if (!error) return insert(p);
        const r = { select: () => r, single: async () => ({ data: null, error }) };
        return r as never;
      };
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
    functions: { invoke: async () => ({ data: null, error: { message: "offline" } }) },
  },
}));

const set = (name: string, codes: Array<[string, string]>) => ({
  id: name,
  name,
  vocabulary: "RxNorm",
  type: "extensional",
  status: "published",
  codes: codes.map(([code, display]) => ({ code, display })),
});
const ANTICOAG = set("Anticoagulants", [["1364430", "apixaban"]]);
const NSAID = set("NSAIDs", [["5640", "ibuprofen"]]);
const patientRow = {
  mrn: "P",
  age: 60,
  gender: "Male",
  status: "Admitted",
  chief_complaint: "Cough",
  allergies: "NKDA",
  snomed_codes: [],
  admission_time: "2026-01-01T00:00:00Z",
};
const P = { id: "u", mrn: "P", name: "Pat", facility: "Memorial Hospital", indication: "Cough" };
const WHO = { clinician: "Dr. Real", medStatus: "Ordered" as const };

const seed = (over: Record<string, Row[]> = {}) => {
  h.onInsert = null;
  h.db = makeFakeDb({
    custom_value_sets: [
      set("Penicillin Class Drugs", [["723", "amoxicillin"]]),
      set("SPEHR Ischemic Stroke", [["422504002", "Ischemic stroke"]]),
      ANTICOAG,
      NSAID,
    ],
    value_set_dependencies: [ANTICOAG, NSAID].map((s) => ({
      consumer: "Safety Alerts Engine",
      value_set_name: s.name,
      custom_value_sets: s,
    })),
    patients: [patientRow],
    ...over,
  });
};
const load = async () => ({
  ...(await import("./order-basket")),
  ...(await import("./order-chart")),
  ...(await import("@/components/orders/basket-store")),
  ...(await import("./order-placement")),
});
const lineOf = (b: { lines: Array<{ item: object }> }, name: string) =>
  b.lines.find((l) => (l.item as { name?: string }).name === name)! as never as {
    id: string;
    check: string;
  };
const checked = (get: () => { lines: Array<{ check: string }> }) =>
  vi.waitFor(() => expect(get().lines.every((l) => l.check !== "checking")).toBe(true), 15000);

beforeEach(() => {
  vi.resetModules();
  seed();
});

describe("adding", () => {
  it("starts each kind of order with its usual details", async () => {
    const m = await load();
    expect(m.medItem("Ceftriaxone")).toMatchObject({
      dose: "1 g",
      route: "IV",
      frequency: "Daily",
    });
    expect(
      m.medItem("Adenosine", {}, { dose: "6 mg", route: "IV", frequency: "Once" }),
    ).toMatchObject({ dose: "6 mg", route: "IV", frequency: "Once" });
    expect(m.labItem("Blood Culture")).toMatchObject({
      priority: "Routine",
      specimen: "Blood culture bottles",
    });
    expect(m.defaultSpecimen("INR")).toBe("Plasma (citrate)");
    expect(m.defaultSpecimen("Creatinine")).toBe("Serum");
    const ct = m.RADIOLOGY_CATALOG.find((e) => e.exam === "CT Abdomen/Pelvis")!;
    expect(m.imagingCodes(m.imagingItem(ct))).toBe(
      "SNOMED 169071000 · CPT 74176 · Without contrast",
    );
    expect(m.imagingCodes(m.imagingItem(ct, { contrast: true }))).toBe(
      "SNOMED 169071000 · CPT 74177 · With contrast",
    );
  });

  it("turns the stroke set into orders, keeping its instructions and priorities", async () => {
    const m = await load();
    expect(
      m.itemFromOrderSet({
        kind: "imaging",
        code: "169069000",
        display: "CT head without contrast",
        priority: "STAT",
      })?.item,
    ).toMatchObject({ exam: { exam: "CT Head" }, priority: "STAT", contrast: false });
    expect(
      m.itemFromOrderSet({
        kind: "med",
        code: "1191",
        display: "Aspirin once haemorrhage is excluded",
        dose: "325 mg",
        frequency: "once",
      }),
    ).toMatchObject({
      item: { name: "Aspirin", dose: "325 mg", frequency: "Once" },
      note: "once haemorrhage is excluded",
    });
    expect(
      m.itemFromOrderSet({
        kind: "imaging",
        code: "169070004",
        display: "CT chest (pulmonary angiogram protocol)",
      })?.item,
    ).toMatchObject({ contrast: true });
    expect(m.itemFromOrderSet({ kind: "nursing", display: "Neuro checks" })).toBeNull();
  });

  it("does not add an order twice, and leaves out of a panel what is already on order", async () => {
    seed({
      lab_orders: [
        {
          id: "l",
          patient_mrn: "P",
          test_type: "Lactate",
          loinc_code: "2519-9",
          status: "Collected",
        },
        {
          id: "k",
          patient_mrn: "P",
          test_type: "Sodium",
          loinc_code: "2951-2",
          status: "Reported",
        },
      ],
    });
    const m = await load();
    const lab = (name: string, loinc: string) => ({
      item: m.labItem(name, { loinc }),
      group: "Set",
    });
    // 2519-9 is an older code of the same lactate test
    expect(await m.addLines("P", [lab("Lactic acid", "2524-7"), lab("Sodium", "2951-2")])).toEqual({
      added: ["Sodium"],
      inBasket: [],
      onOrder: ["Lactic acid"],
    });
    expect((await m.addLines("P", [lab("sodium", "2951-2")])).inBasket).toEqual(["sodium"]);
    expect(m.getBasket("P").lines).toHaveLength(1);
    expect(m.getBasket("Q").lines).toHaveLength(0);
  });
});

describe("warnings", () => {
  it("interrupts on an allergy and asks for a typed reason before signing", async () => {
    seed({ patients: [{ ...patientRow, allergies: "Penicillin (Hives)" }] });
    const m = await load();
    await m.addLines("P", [{ item: m.medItem("Amoxicillin") }]);
    await checked(() => m.getBasket("P"));
    const [line] = m.getBasket("P").lines;
    expect(m.warningsOf(m.getBasket("P"), line)).toMatchObject([
      { tier: "interruptive", title: "Allergy" },
    ]);
    await expect(m.signBasket(P, WHO)).rejects.toThrow("Override reason is missing");
    expect(h.db!.tables.medication_orders ?? []).toEqual([]);

    m.setOverride("P", line.id, "   ");
    expect(m.openProblems(m.getBasket("P"))).toHaveLength(1);
    m.setOverride("P", line.id, "Tolerated before");
    expect(m.openProblems(m.getBasket("P"))).toHaveLength(0);
    expect(await m.signBasket(P, WHO)).toMatchObject([{ outcome: "placed" }]);
    expect(h.db!.tables.clinical_safety_alerts).toMatchObject([
      { status: "Overridden", rationale: "Tolerated before", decided_by: "Dr. Real" },
    ]);
  });

  it("checks the drugs in the basket against each other, and again when one is removed", async () => {
    const m = await load();
    await m.addLines("P", [{ item: m.medItem("Apixaban", { code: "1364430" }) }]);
    await m.addLines("P", [{ item: m.medItem("Ibuprofen", { code: "5640" }) }]);
    await checked(() => m.getBasket("P"));
    const b = m.getBasket("P");
    expect(b.lines.map((l) => m.warningsOf(b, l).map((w) => w.title))).toEqual([
      ["Interaction"],
      ["Interaction"],
    ]);
    m.removeLines("P", [lineOf(b, "Apixaban").id]);
    await vi.waitFor(() => expect(m.getBasket("P").lines[0].safety).toEqual([]));
  });

  it("asks again when a warning turns up after the reason was given", async () => {
    const m = await load();
    const w = (id: string) => ({ id, tier: "interruptive" as const, title: id, message: id });
    const line = {
      id: "1",
      item: m.medItem("Aspirin"),
      check: "checked" as const,
      safety: [],
      override: { reason: "ok", ids: ["a"] },
    };
    expect(m.lineProblems(line, [w("a")])).toEqual([]);
    expect(m.lineProblems(line, [w("a"), w("b")])).toEqual(["Override reason is missing"]);
    expect(m.lineProblems({ ...line, check: "checking" }, [w("a")])).toEqual([
      "Safety check still running",
    ]);
  });

  it("tells a duplicate the database refuses from one that is only worth knowing", async () => {
    const now = new Date().toISOString();
    seed({
      medication_orders: [
        {
          id: "1",
          patient_mrn: "P",
          medication_name: "Aspirin",
          status: "Dispensed",
          created_at: now,
        },
        {
          id: "2",
          patient_mrn: "P",
          medication_name: "Famotidine",
          status: "Administered",
          administered_at: now,
        },
        {
          id: "3",
          patient_mrn: "P",
          medication_name: "Warfarin",
          status: "Cancelled",
          created_at: now,
        },
        {
          id: "4",
          patient_mrn: "P",
          medication_name: "Sodium chloride 0.9%",
          status: "Ordered",
          created_at: now,
        },
      ],
    });
    const m = await load();
    const chart = await m.loadOrderChart("P");
    const of = (name: string) => m.chartWarnings(m.medItem(name), chart);
    expect(of("aspirin")).toMatchObject([{ blocks: true, tier: "interruptive" }]);
    expect(of("Famotidine")).toMatchObject([{ tier: "passive", id: "duplicate-given" }]);
    expect(of("Warfarin")).toEqual([]);
    expect(of("Sodium bicarbonate")).toEqual([]);
  });

  it("warns on contrast with an allergy to it or low kidney function", async () => {
    seed({
      patients: [{ ...patientRow, allergies: "Iodinated contrast (Rash)" }],
      lab_orders: [
        {
          id: "c",
          patient_mrn: "P",
          test_type: "Creatinine",
          loinc_code: "2160-0",
          status: "Reported",
          result_value: "Creatinine: 4.0 mg/dL [HIGH]  (Reference 0.6–1.3 mg/dL)",
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
    });
    const m = await load();
    const chart = await m.loadOrderChart("P");
    expect(chart.renal).toMatchObject({ creatinine: 4, egfr: 16 });
    const ct = m.RADIOLOGY_CATALOG.find((e) => e.exam === "CT Chest")!;
    expect(
      m.chartWarnings(m.imagingItem(ct, { contrast: true }), chart).map((w) => [w.id, w.tier]),
    ).toEqual([
      ["contrast-allergy", "interruptive"],
      ["contrast-renal", "passive"],
    ]);
    expect(m.chartWarnings(m.imagingItem(ct), chart)).toEqual([]);
  });

  it("computes eGFR as CKD-EPI 2021 does", async () => {
    const m = await load();
    expect(m.egfr(1.0, 50, "Female")).toBe(69);
    expect(m.egfr(1.0, 50, "Male")).toBe(92);
    expect(m.egfr(1.0, 12, "Male")).toBeNull();
    expect(m.egfr(1.0, 50, "unknown")).toBeNull();
  });
});

describe("sign all", () => {
  it("reports held, rejected, refused and placed lines separately, and keeps only what failed", async () => {
    const m = await load();
    await m.addLines("P", [
      ...["Aspirin", "Famotidine", "Metoprolol"].map((n) => ({ item: m.medItem(n) })),
      { item: m.labItem("Sodium", { loinc: "2951-2", priority: "STAT" }) },
      { item: m.imagingItem(m.RADIOLOGY_CATALOG[0], { indication: "Cough" }) },
    ]);
    await checked(() => m.getBasket("P"));
    h.onInsert = (table, row) => {
      if (row.medication_name === "Aspirin") row.status = "HELD_SAFETY_REVIEW";
      if (row.medication_name === "Famotidine") row.status = "REJECTED_SAFETY_ALERT";
      if (row.medication_name === "Metoprolol") return { code: "23505" };
      if (table === "radiology_orders") row.status = "ordered";
    };
    const results = await m.signBasket(P, WHO);
    expect(results.map((r) => [r.name, r.outcome])).toEqual([
      ["Aspirin", "held"],
      ["Famotidine", "rejected"],
      ["Metoprolol", "failed"],
      ["Sodium", "placed"],
      ["Chest X-ray", "placed"],
    ]);
    const b = m.getBasket("P");
    expect(b.signing).toBe(false);
    expect(b.lines).toMatchObject([
      { item: { name: "Metoprolol" }, error: expect.stringContaining("already has an order") },
    ]);
    expect(h.db!.tables.lab_orders[0]).toMatchObject({ priority: "STAT", specimen: "Serum" });
    expect(h.db!.tables.radiology_orders[0]).toMatchObject({
      contrast: null,
      requested_by: "Dr. Real",
    });
  });

  it("places nothing while one line is not ready", async () => {
    const m = await load();
    await m.addLines("P", [
      { item: m.labItem("Sodium") },
      { item: m.imagingItem(m.RADIOLOGY_CATALOG[0]) },
    ]);
    await expect(m.signBasket(P, WHO)).rejects.toThrow("Clinical indication is missing");
    expect(h.db!.tables.lab_orders ?? []).toEqual([]);
    expect(m.getBasket("P").signing).toBe(false);
  });

  it("still places the order, and says so, when the database has no column for its details yet", async () => {
    const m = await load();
    await m.addLines("P", [{ item: m.labItem("Sodium", { loinc: "2951-2", priority: "STAT" }) }]);
    h.onInsert = (_t, row) => ("priority" in row ? { code: "PGRST204" } : undefined);
    const [r] = await m.signBasket(P, WHO);
    expect(r).toMatchObject({ outcome: "placed", message: expect.stringContaining("Priority") });
    expect(h.db!.tables.lab_orders).toHaveLength(1);
  });

  it("does not order again what someone else ordered a moment ago", async () => {
    const m = await load();
    await m.addLines("P", [{ item: m.labItem("Sodium") }]);
    h.db!.tables.lab_orders = [
      {
        id: "x",
        patient_mrn: "P",
        test_type: "Sodium",
        status: "Reported",
        created_at: new Date().toISOString(),
      },
    ];
    expect(await m.signBasket(P, WHO)).toMatchObject([{ outcome: "failed" }]);
    expect(h.db!.tables.lab_orders).toHaveLength(1);
  });

  it("ignores a second signature while the first is running", async () => {
    const m = await load();
    await m.addLines("P", [{ item: m.labItem("Sodium", { loinc: "2951-2" }) }]);
    const [a, b] = await Promise.all([m.signBasket(P, WHO), m.signBasket(P, WHO)]);
    expect([a.length, b.length]).toEqual([1, 0]);
    expect(h.db!.tables.lab_orders).toHaveLength(1);
  });
});

describe("changing an order", () => {
  const order = {
    id: "1",
    patient_mrn: "P",
    medication_name: "Metoprolol",
    dose: "25 mg",
    route: "PO",
  };
  const setup = async (status: string) => {
    seed({
      medication_orders: [{ ...order, status, frequency: "BID", created_at: "2026-01-01" }],
      clinical_safety_alerts: [{ id: "a", medication_order_id: "1", status: "Pending Review" }],
    });
    const c = await import("./order-changes");
    const { chartOrder } = await import("./order-chart");
    return { c, o: chartOrder("med", h.db!.tables.medication_orders[0]) };
  };

  it("discontinues with a reason, closing the alert that was waiting on it", async () => {
    const { c, o } = await setup("HELD_SAFETY_REVIEW");
    await expect(c.discontinueOrder(o, P, "Dr. Real", " ")).rejects.toThrow("reason is required");
    expect(await c.discontinueOrder(o, P, "Dr. Real", "Bradycardia")).toBeNull();
    expect(h.db!.tables.medication_orders[0].status).toBe("Cancelled");
    expect(h.db!.tables.clinical_safety_alerts[0]).toMatchObject({
      status: "Rejected",
      decided_by: "Dr. Real",
    });
    expect(h.db!.tables.cds_overrides).toMatchObject([
      { decision: "Discontinued", reason: "Bradycardia" },
    ]);
  });

  it("sends a changed medication back to the pharmacist, but never releases a held one", async () => {
    const a = await setup("Approved");
    await a.c.modifyOrder(a.o, P, "Dr. Real", { dose: "50 mg", route: "PO" }, "Rate high");
    expect(h.db!.tables.medication_orders[0]).toMatchObject({
      dose: "50 mg",
      status: "PENDING_VERIFICATION",
      verified_by: null,
    });
    expect(h.db!.tables.cds_overrides[0].reason).toBe("Rate high (dose 25 mg -> 50 mg)");
    const b = await setup("HELD_SAFETY_REVIEW");
    await b.c.modifyOrder(b.o, P, "Dr. Real", { dose: "50 mg" }, "Rate high");
    expect(h.db!.tables.medication_orders[0].status).toBe("HELD_SAFETY_REVIEW");
  });

  it("changes nothing when the order has moved on, is given, or nothing differs", async () => {
    const { c, o } = await setup("Ordered");
    await expect(c.modifyOrder(o, P, "D", { dose: "25 mg" }, "x")).rejects.toThrow("Nothing was");
    h.db!.tables.medication_orders[0].status = "Dispensed";
    await expect(c.discontinueOrder(o, P, "D", "x")).rejects.toThrow("moved on");
    expect(h.db!.tables.cds_overrides ?? []).toEqual([]);
    expect(c.canDiscontinue({ ...o, status: "Administered" })).toBe(false);
    expect(c.canModify({ ...o, status: "Dispensed" })).toBe(false);
  });
});

describe("search and favourites", () => {
  it("ranks a name that starts with the text first, and finds a test by its other name", async () => {
    const s = await import("./order-search");
    const labels = (q: string) => s.searchHits(s.BUILT_IN_HITS, q).map((x) => x.label);
    expect(labels("ct h")[0]).toBe("CT Head");
    expect(labels("potas")[0]).toBe("Potassium");
    expect(labels("cbc")[0]).toMatch(/CBC/);
    expect(labels("x")).toEqual([]);
    expect(s.freeTextHits("ab")).toEqual([]);
  });

  it("stores a favourite without the reason of the patient it was starred on", async () => {
    const f = await import("./order-favorites");
    const { favoriteKey, medItem } = await import("./order-basket");
    const item = medItem("Aspirin", { indication: "Chest pain" });
    expect(f.asTemplate(item)).toMatchObject({ dose: "81 mg", indication: "" });
    expect(favoriteKey(medItem("Aspirin", { dose: "325 mg" }))).not.toBe(favoriteKey(item));
    h.db!.tables.order_favorites = [
      { clinician_name: "A", item: f.asTemplate(item) },
      { clinician_name: "A", item: { kind: "nonsense" } },
      { clinician_name: "B", item: f.asTemplate(item) },
    ];
    expect(await f.loadFavorites("A")).toMatchObject([{ kind: "med", name: "Aspirin" }]);
  });
});
