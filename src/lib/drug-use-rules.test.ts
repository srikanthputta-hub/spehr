/**
 * Wave 1, second half: the two-set use kinds (drug_pair_alert, drug_condition_alert) and patients.snomed_codes as a
 * source of current codes. Pure evaluators first, then the validator and the migration, then the engine and the CDS
 * watcher end to end on a fake database.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeUseSpec,
  drugConditionAlertRules,
  drugPairAlertRules,
  resetUseWarnings,
  resolveUses,
  validateValueSetUse,
  type UsesSnapshot,
  type ValueSetUseOf,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  evaluateDrugConditionAlerts,
  evaluateDrugPairAlerts,
  ingredientKey,
  mergeCurrentFindings,
  sameDrug,
  setDisplayFor,
  type MatchableValueSet,
} from "../../supabase/functions/_shared/safety-alerts-matching";
import { USE_CATALOGUE } from "../../supabase/functions/_shared/use-catalogue";
import { liveMatchColumns } from "../../supabase/functions/_shared/requirement-content";
import { dbLiveCounter } from "../../supabase/functions/_shared/requirement-content-io";
import { makeFakeDb, type Row } from "./test-support/fake-supabase";

/* ------------------------------------------------------------------ */
/*  Fixtures                                                           */
/* ------------------------------------------------------------------ */

const QT = "SPEHR QT Prolonging Drugs";
const RAAS = "SPEHR ACE Inhibitors and ARBs";
const K = "SPEHR Potassium Supplements and Potassium-Sparing Diuretics";
const NEPHRO = "SPEHR Nephrotoxic Drugs";
const CKD = "SPEHR Chronic Kidney Disease";

const vs = (name: string, ...codes: Array<[string, string?]>): MatchableValueSet & Row => ({
  id: `vs-${name}`,
  name,
  status: "published",
  codes: codes.map(([code, display]) => ({ code, display })),
});

const SETS: Record<string, MatchableValueSet & Row> = {
  [QT]: vs(QT, ["26225", "ondansetron"], ["203148", "ondansetron hydrochloride"], ["1298839"]),
  [RAAS]: vs(RAAS, ["29046", "lisinopril"]),
  [K]: vs(K, ["8591", "potassium chloride"]),
  [NEPHRO]: vs(NEPHRO, ["11124", "vancomycin"]),
  [CKD]: vs(CKD, ["709044004", "Chronic kidney disease"]),
  "Sepsis Indicators": vs("Sepsis Indicators", ["91302008", "Sepsis (disorder)"]),
  "Acute Coronary Syndrome Presentations": vs("Acute Coronary Syndrome Presentations", [
    "394659003",
    "Acute coronary syndrome (disorder)",
  ]),
};
const sets = (name: string) => SETS[name];

const catalogueUse = (name: string) => USE_CATALOGUE.find((o) => o.name === name)!.use;
const usesOf = <T extends "drug_pair_alert" | "drug_condition_alert">(t: T, ...names: string[]) =>
  names.map((n) => {
    const v = validateValueSetUse({ ...catalogueUse(n), enabled: true });
    if (!v.ok) throw new Error(v.reason);
    return v.use as ValueSetUseOf<T>;
  });

const pairRules = () => drugPairAlertRules(usesOf("drug_pair_alert", QT, RAAS, K));
const condRules = () => drugConditionAlertRules(usesOf("drug_condition_alert", NEPHRO));

const med = (code: string, name: string, status = "Administered") => ({ code, name, status });

afterEach(() => resetUseWarnings());

/* ------------------------------------------------------------------ */
/*  Validator and rules                                                */
/* ------------------------------------------------------------------ */

describe("drug_pair_alert / drug_condition_alert rows", () => {
  const pair = catalogueUse(RAAS);
  const cond = catalogueUse(NEPHRO);

  it("accept the catalogue's rows and describe them", () => {
    expect(validateValueSetUse(pair).ok).toBe(true);
    expect(validateValueSetUse(cond).ok).toBe(true);
    expect(describeUseSpec(pair)).toBe(
      `HIGH drug pair alert (rule9-raas-hyperkalaemia: ${RAAS} x ${K})`,
    );
    expect(describeUseSpec(cond)).toBe(
      `HIGH drug-condition alert (rule10-nephrotoxic-ckd: ${NEPHRO} x ${CKD})`,
    );
  });

  it.each([
    [{ ...pair, config: { ...pair.config, kind: "Clinical-Acuity" } }, 'kind must be "Drug-Drug"'],
    [{ ...pair, config: { ...pair.config, severity: "MODERATE" } }, "severity"],
    [{ ...pair, config: { ...pair.config, b_set: "" } }, "b_set"],
    [{ ...pair, config: { ...pair.config, rule_key: "Rule 9" } }, "rule_key"],
    [{ ...pair, value_set_name: "Some other set" }, "must belong to its a_set or b_set"],
    [{ ...cond, config: { ...cond.config, kind: "Drug-Drug" } }, 'kind must be "Clinical-Acuity"'],
    [{ ...cond, config: { ...cond.config, condition_set: 7 } }, "condition_set"],
    [{ ...cond, value_set_name: CKD }, "must belong to its drug_set"],
  ])("reject a malformed row (%#)", (row, why) => {
    const v = validateValueSetUse(row);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toContain(why);
  });

  it("group a pair's two rows (one per drug set) into one rule, with set A's row naming it", () => {
    const rules = pairRules();
    expect(rules.map((r) => [r.ruleKey, r.aSet, r.bSet])).toEqual([
      ["rule8-qt-prolongation", QT, QT],
      ["rule9-raas-hyperkalaemia", RAAS, K],
    ]);
    // a tuned B row does not override A's message
    const [a, b] = usesOf("drug_pair_alert", RAAS, K);
    const tuned = { ...b, config: { ...b.config, message: "tuned on the B row" } };
    expect(drugPairAlertRules([tuned, a])[0].message).toBe(a.config.message);
    expect(drugPairAlertRules([tuned])[0].message).toBe("tuned on the B row");
  });

  it("have no built-in defaults: nothing runs until a row exists", () => {
    const snap: UsesSnapshot = { source: "table", keys: new Set(), valid: [], invalid: [] };
    expect(resolveUses(snap, "drug_pair_alert", "Safety Alerts Engine", [])).toEqual([]);
    expect(resolveUses(null, "drug_condition_alert", "Safety Alerts Engine", [])).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  Pure evaluators                                                    */
/* ------------------------------------------------------------------ */

describe("evaluateDrugPairAlerts", () => {
  it("fires symmetrically: the new order in either set against a current order in the other", () => {
    const k = evaluateDrugPairAlerts({
      rules: pairRules(),
      sets,
      meds: [med("29046", "Lisinopril")],
      newOrder: { code: "8591", name: "Potassium Chloride" },
    });
    expect(k).toHaveLength(1);
    expect(k[0]).toMatchObject({
      ruleKey: "rule9-raas-hyperkalaemia",
      kind: "Drug-Drug",
      severity: "HIGH",
      triggerCode: "lisinopril+potassium",
      triggerDisplay: "Potassium Chloride + Lisinopril",
      partner: { code: "29046", name: "Lisinopril" },
      valueSetNames: [RAAS, K],
    });
    const l = evaluateDrugPairAlerts({
      rules: pairRules(),
      sets,
      meds: [med("8591", "Potassium Chloride")],
      newOrder: { code: "29046", name: "Lisinopril" },
    });
    expect(l.map((d) => d.triggerCode)).toEqual(["lisinopril+potassium"]); // same pair, same key
  });

  it("ignores rejected, cancelled, stopped and discontinued orders (as Rule 2)", () => {
    for (const status of ["REJECTED_SAFETY_ALERT", "Cancelled", "Stopped", "discontinued"])
      expect(
        evaluateDrugPairAlerts({
          rules: pairRules(),
          sets,
          meds: [med("29046", "Lisinopril", status)],
          newOrder: { code: "8591", name: "Potassium Chloride" },
        }),
        status,
      ).toEqual([]);
  });

  it("QT with itself: two different QT drugs fire, the same drug under two codes does not", () => {
    const two = evaluateDrugPairAlerts({
      rules: pairRules(),
      sets,
      meds: [med("1298839", "Azithromycin")],
      newOrder: { code: "26225", name: "Ondansetron" },
    });
    expect(two.map((d) => [d.ruleKey, d.triggerCode, d.valueSetNames])).toEqual([
      ["rule8-qt-prolongation", "azithromycin+ondansetron", [QT]],
    ]);
    const same = evaluateDrugPairAlerts({
      rules: pairRules(),
      sets,
      meds: [med("26225", "Ondansetron")],
      newOrder: { code: "203148", name: "Ondansetron hydrochloride" },
    });
    expect(same).toEqual([]);
    expect(sameDrug({ code: "26225", name: "" }, { code: "26225", name: "x" })).toBe(true);
    expect(ingredientKey("Ondansetron HCl 4 MG")).toBe("ondansetron");
  });

  it("is silent until both sets are published", () => {
    expect(
      evaluateDrugPairAlerts({
        rules: pairRules(),
        sets: (n) => (n === K ? undefined : SETS[n]),
        meds: [med("29046", "Lisinopril")],
        newOrder: { code: "8591", name: "Potassium Chloride" },
      }),
    ).toEqual([]);
  });

  it("without a new order, checks every pair of current orders once", () => {
    const d = evaluateDrugPairAlerts({
      rules: pairRules(),
      sets,
      meds: [
        med("29046", "Lisinopril"),
        med("8591", "Potassium Chloride"),
        med("29046", "Lisinopril"), // a repeat order of the same drug
        med("26225", "Ondansetron"),
        med("1298839", "Azithromycin"),
        med("203148", "Ondansetron"),
      ],
    });
    expect(d.map((x) => [x.ruleKey, x.triggerCode])).toEqual([
      ["rule8-qt-prolongation", "azithromycin+ondansetron"],
      ["rule9-raas-hyperkalaemia", "lisinopril+potassium"],
    ]);
  });

  it("does nothing for a drug in neither set, or a new order without a code", () => {
    const meds = [med("29046", "Lisinopril")];
    expect(
      evaluateDrugPairAlerts({
        rules: pairRules(),
        sets,
        meds,
        newOrder: { code: "5640", name: "Ibuprofen" },
      }),
    ).toEqual([]);
    expect(
      evaluateDrugPairAlerts({
        rules: pairRules(),
        sets,
        meds,
        newOrder: { code: "", name: "Potassium" },
      }),
    ).toEqual([]);
  });
});

describe("evaluateDrugConditionAlerts", () => {
  it("fires for an active drug in the drug set while a current condition is in the condition set", () => {
    const d = evaluateDrugConditionAlerts({
      rules: condRules(),
      sets,
      orders: [med("11124", "Vancomycin"), med("11124", "Vancomycin"), med("29046", "Lisinopril")],
      conditions: [{ code: "709044004", display: "" }],
    });
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({
      ruleKey: "rule10-nephrotoxic-ckd",
      kind: "Clinical-Acuity",
      triggerCode: "vancomycin",
      triggerDisplay: "Vancomycin with Chronic kidney disease",
      valueSetNames: [NEPHRO, CKD],
    });
  });

  it("is silent without the condition, with an inactive order, or before the condition set is published", () => {
    const base = { rules: condRules(), sets };
    expect(
      evaluateDrugConditionAlerts({
        ...base,
        orders: [med("11124", "Vancomycin")],
        conditions: [],
      }),
    ).toEqual([]);
    expect(
      evaluateDrugConditionAlerts({
        ...base,
        orders: [med("11124", "Vancomycin", "Cancelled")],
        conditions: [{ code: "709044004", display: "CKD" }],
      }),
    ).toEqual([]);
    expect(
      evaluateDrugConditionAlerts({
        ...base,
        sets: (n) => (n === CKD ? undefined : SETS[n]),
        orders: [med("11124", "Vancomycin")],
        conditions: [{ code: "709044004", display: "CKD" }],
      }),
    ).toEqual([]);
  });
});

describe("mergeCurrentFindings (conditions + patients.snomed_codes)", () => {
  it("keeps the condition rows as they were and adds codes held only on the patient row", () => {
    const conds = [{ code: "91302008", display: "Sepsis" }];
    expect(mergeCurrentFindings(conds, ["91302008", " 394659003 ", "", null])).toEqual([
      { code: "91302008", display: "Sepsis" },
      { code: "394659003", display: "" },
    ]);
    expect(mergeCurrentFindings(conds, null)).toEqual(conds);
    expect(setDisplayFor(SETS[CKD], "709044004")).toBe("Chronic kidney disease");
    expect(setDisplayFor(SETS[CKD], "1")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/*  Catalogue, live-match check and migration                          */
/* ------------------------------------------------------------------ */

describe("the drug orders in the catalogue", () => {
  it("carry the whole rule on each drug set; the CKD partner is the existing chip order, not a duplicate", () => {
    expect(catalogueUse(RAAS).config).toEqual(catalogueUse(K).config);
    expect(catalogueUse(QT).config).toMatchObject({ a_set: QT, b_set: QT });
    expect(USE_CATALOGUE.filter((o) => o.name === CKD)).toHaveLength(1);
    for (const n of [NEPHRO, "SPEHR Renally Cleared Drugs Requiring Dose Adjustment"])
      expect(catalogueUse(n).config).toMatchObject({ drug_set: n, condition_set: CKD });
    const drugs = USE_CATALOGUE.filter((o) => o.vocabulary === "RxNorm");
    // wave 2 after wave 1; 27 is SPEHR Statins (a care gap, wave 2 step 3); 37-40 the wave 3 care-gap drug sets; 41
    // SPEHR Systemic Antibiotics (wave 4)
    expect(drugs.map((o) => o.rank)).toEqual([10, 11, 12, 13, 14, 18, 20, 27, 37, 38, 39, 40, 41]);
    const keys = USE_CATALOGUE.map((o) => o.use.config.rule_key).filter(Boolean);
    // pairs share a key; every other rule is unique
    expect(new Set(keys).size).toBe(keys.length - 1);
  });
});

describe("live-match check counts patients.snomed_codes", () => {
  it("lists it for conditions and counts an array column element by element", async () => {
    expect(liveMatchColumns("SNOMED CT", "condition")).toEqual([
      "conditions.snomed_code",
      "patients.snomed_codes",
    ]);
    const db = makeFakeDb({
      conditions: [{ snomed_code: "91302008" }],
      patients: [
        { snomed_codes: ["394659003", "91302008"] },
        { snomed_codes: ["394659003", "394659003"] },
        { snomed_codes: ["38341003"] },
        { snomed_codes: null },
      ],
    });
    const counts = await dbLiveCounter(db as never)(liveMatchColumns("SNOMED CT", "condition"), [
      "394659003",
      "91302008",
    ]);
    expect(counts).toEqual({
      "conditions.snomed_code": { "91302008": 1 },
      "patients.snomed_codes": { "394659003": 2, "91302008": 1 },
    });
  });
});

describe("migration 20261216100000_value_set_uses_drug_rules.sql", () => {
  const sql = readFileSync(
    resolve(__dirname, "../../supabase/migrations/20261216100000_value_set_uses_drug_rules.sql"),
    "utf8",
  );
  it("widens the type check, validates both kinds, ties a row to its drug set, and lets Finish wire them", () => {
    expect(sql).toMatch(/DROP CONSTRAINT IF EXISTS value_set_uses_use_type_check/);
    expect(sql).toMatch(/'drug_pair_alert', 'drug_condition_alert'\)\);/);
    expect(sql).toMatch(/WHEN 'drug_pair_alert' THEN[\s\S]*c->>'kind' = 'Drug-Drug'/);
    expect(sql).toMatch(/WHEN 'drug_condition_alert' THEN[\s\S]*c->>'kind' = 'Clinical-Acuity'/);
    expect(sql).toMatch(/value_set_uses_owner_chk/);
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.packet_link_use[\s\S]*'drug_pair_alert', 'drug_condition_alert'\) THEN/,
    );
    // writes no data
    expect(sql).not.toMatch(
      /INSERT INTO public\.value_set_uses \(consumer, value_set_name, use_type, config, enabled, notes\)/,
    );
    expect(sql).not.toMatch(/\$(seed|uses)\$/);
  });
});

/* ------------------------------------------------------------------ */
/*  The engine and the CDS watcher on a fake database                  */
/* ------------------------------------------------------------------ */

const h = vi.hoisted(() => ({
  db: null as null | ReturnType<typeof import("./test-support/fake-supabase").makeFakeDb>,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (t: string) => h.db!.from(t),
    rpc: () => Promise.resolve({ data: null, error: null }),
  },
}));

const BOUND: Record<string, string[]> = {
  "Safety Alerts Engine": [QT, RAAS, K, NEPHRO, "Sepsis Indicators"],
  "CDS Order Sets": ["Acute Coronary Syndrome Presentations"],
};
vi.mock("@/lib/value-set-registry", () => ({
  loadPublishedValueSetsForConsumer: vi.fn(async (key: { consumer?: string }) =>
    (BOUND[key.consumer ?? ""] ?? []).map((n) => ({ value_set_name: n, row: SETS[n] })),
  ),
  requestTerminologyUpdate: vi.fn(async () => null),
}));

const USE_ROWS = [catalogueUse(QT), catalogueUse(RAAS), catalogueUse(K), catalogueUse(NEPHRO)].map(
  (u) => ({ ...u, enabled: true }),
);

const ADMIT = "2000-01-01T00:00:00Z";
function seed(over: Record<string, Row[]> = {}) {
  h.db = makeFakeDb({
    value_set_uses: USE_ROWS,
    custom_value_sets: Object.values(SETS),
    allergies: [],
    clinical_safety_alerts: [],
    auto_doc_logs: [],
    conditions: [],
    medication_orders: [],
    nlp_audit_logs: [],
    ...over,
  });
  return h.db;
}
const patient = (mrn: string, extra: Row = {}): Row => ({
  mrn,
  name: `Patient ${mrn}`,
  facility_name: "SPEHR General",
  status: "Admitted",
  admission_time: ADMIT,
  snomed_codes: [],
  ...extra,
});
const alerts = () => h.db!.tables.clinical_safety_alerts;

describe("engine: drug rules on a new order", () => {
  it("fires the hyperkalaemia pair, holds the new order, and never twice", async () => {
    const { runMedicationOrderRules } = await import("./safety-alerts-engine");
    seed({
      patients: [patient("P1")],
      medication_orders: [
        {
          id: "mo-l",
          patient_mrn: "P1",
          rxnorm_code: "29046",
          medication_name: "Lisinopril",
          status: "Administered",
        },
        {
          id: "mo-k",
          patient_mrn: "P1",
          rxnorm_code: "8591",
          medication_name: "Potassium Chloride",
          status: "PENDING_PHARMACY",
        },
      ],
    });
    const evt = {
      mrn: "P1",
      rxnorm_code: "8591",
      medication_name: "Potassium Chloride",
      medication_order_id: "mo-k",
    };
    await runMedicationOrderRules(evt);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({
      rule_id: "rule9-raas-hyperkalaemia",
      kind: "Drug-Drug",
      drug: "Potassium Chloride",
      drug_b: "Lisinopril",
      medication_order_id: "mo-k",
    });
    expect(alerts()[0].family).toContain("[rule9-raas-hyperkalaemia:lisinopril+potassium]");
    expect(h.db!.tables.medication_orders.find((m) => m.id === "mo-k")!.status).toBe(
      "HELD_SAFETY_REVIEW",
    );
    await runMedicationOrderRules(evt);
    expect(alerts()).toHaveLength(1);
  });

  it("does not fire against a rejected order, nor for the same QT drug under another code", async () => {
    const { runMedicationOrderRules } = await import("./safety-alerts-engine");
    seed({
      patients: [patient("P2")],
      medication_orders: [
        {
          patient_mrn: "P2",
          rxnorm_code: "29046",
          medication_name: "Lisinopril",
          status: "REJECTED_SAFETY_ALERT",
        },
        {
          patient_mrn: "P2",
          rxnorm_code: "26225",
          medication_name: "Ondansetron",
          status: "Administered",
        },
      ],
    });
    await runMedicationOrderRules({
      mrn: "P2",
      rxnorm_code: "8591",
      medication_name: "Potassium Chloride",
    });
    await runMedicationOrderRules({
      mrn: "P2",
      rxnorm_code: "203148",
      medication_name: "Ondansetron",
    });
    expect(alerts()).toEqual([]);
    await runMedicationOrderRules({
      mrn: "P2",
      rxnorm_code: "1298839",
      medication_name: "Azithromycin",
    });
    expect(alerts().map((a) => a.rule_id)).toEqual(["rule8-qt-prolongation"]);
  });
});

describe("engine: runConditionRules reads patients.snomed_codes and the standing drug rules", () => {
  it("a sepsis code held only on patients.snomed_codes now raises rule 4, named as the set names it", async () => {
    const { runConditionRules } = await import("./safety-alerts-engine");
    seed({ patients: [patient("P3", { snomed_codes: ["91302008"] })] });
    await runConditionRules("P3");
    expect(alerts().map((a) => a.rule_id)).toEqual(["rule4-sepsis"]);
    expect(alerts()[0].family).toContain("[rule4-sepsis:91302008] (Sepsis (disorder))");
  });

  it("a code on both the conditions row and the patient row fires once, as before (the row's display)", async () => {
    const { runConditionRules } = await import("./safety-alerts-engine");
    seed({
      patients: [patient("P4", { snomed_codes: ["91302008"] })],
      conditions: [
        {
          mrn: "P4",
          snomed_code: "91302008",
          snomed_display: "Sepsis",
          category: "encounter-diagnosis",
          clinical_status: "active",
        },
      ],
    });
    await runConditionRules("P4");
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].family).toContain("[rule4-sepsis:91302008] (Sepsis)");
  });

  it("vancomycin with CKD charted as medical history fires rule 10 (CKD read from the library), no order held", async () => {
    const { runConditionRules } = await import("./safety-alerts-engine");
    seed({
      patients: [patient("P5")],
      conditions: [
        {
          mrn: "P5",
          snomed_code: "709044004",
          snomed_display: "Chronic kidney disease",
          category: "medical-history",
          clinical_status: "active",
        },
      ],
      medication_orders: [
        {
          id: "mo-v",
          patient_mrn: "P5",
          rxnorm_code: "11124",
          medication_name: "Vancomycin",
          status: "Administered",
        },
      ],
    });
    await runConditionRules("P5");
    expect(alerts().map((a) => [a.rule_id, a.kind, a.drug, a.medication_order_id])).toEqual([
      ["rule10-nephrotoxic-ckd", "Clinical-Acuity", "Vancomycin", null],
    ]);
    expect(h.db!.tables.medication_orders[0].status).toBe("Administered");
    await runConditionRules("P5");
    expect(alerts()).toHaveLength(1);
  });

  it("does nothing for a discharged patient", async () => {
    const { runConditionRules } = await import("./safety-alerts-engine");
    seed({ patients: [patient("P6", { status: "Discharged", snomed_codes: ["91302008"] })] });
    await runConditionRules("P6");
    expect(alerts()).toEqual([]);
  });
});

describe("CDS watcher: an order-set trigger code held only on patients.snomed_codes", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
      dispatchEvent: () => true,
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("suggests the ACS order set", async () => {
    const { processCdsForMrn, patientSnomedCodes } =
      await import("@/hooks/useCdsSuggestionsWatcher");
    seed({ patients: [patient("P7", { snomed_codes: ["394659003"] })] });
    await processCdsForMrn("P7");
    const saved = JSON.parse(store.get("spehr.cds.suggestions.P7") ?? "null");
    expect(saved?.suggestions.map((s: Row) => [s.id, s.triggerCode])).toEqual([
      ["acs", "394659003"],
    ]);
    expect(patientSnomedCodes({ snomed_codes: [" 1 ", "", null] })).toEqual(["1"]);
    expect(patientSnomedCodes(null)).toEqual([]);
  });

  it("keeps the trigger code a conditions row gave before", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    seed({
      patients: [patient("P8", { snomed_codes: ["394659003", "91302008"] })],
      conditions: [
        {
          mrn: "P8",
          snomed_code: "91302008",
          category: "encounter-diagnosis",
          clinical_status: "active",
        },
      ],
    });
    await processCdsForMrn("P8");
    const saved = JSON.parse(store.get("spehr.cds.suggestions.P8") ?? "null");
    const ids = saved.suggestions.map((s: Row) => [s.id, s.triggerCode]);
    expect(ids).toContainEqual(["acs", "394659003"]);
    expect(ids).toContainEqual(["sepsis-bundle", "91302008"]);
    expect(ids).toContainEqual(["infection-workup", "91302008"]);
  });
});
