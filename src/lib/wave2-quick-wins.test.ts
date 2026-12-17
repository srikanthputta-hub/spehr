/**
 * Wave 2, step 1 ("quick wins"): six uses on existing kinds. Three catalogue orders (duplicate inhaled
 * anticholinergic rule 13, UTI order-set trigger, non-aspirin NSAID x ACE inhibitor/ARB rule 15) and three bindings of
 * already-published sets by migration (CAP order-set trigger, duplicate anticoagulation rule 14, anticoagulant x
 * current ischaemic stroke rule 16). Data and migration first, then the pure evaluators, then the engine and the CDS
 * watcher end to end on a fake database.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANTICOAGULANTS,
  USE_CATALOGUE,
  WAVE2_PUBLISHED_USES,
} from "../../supabase/functions/_shared/use-catalogue";
import {
  CATALOGUE_WIP_CAP,
  catalogueDependencyRow,
  planCatalogueOrders,
} from "../../supabase/functions/_shared/catalogue-orders";
import {
  SEARCH_PLAN_REGISTRY,
  normText,
} from "../../supabase/functions/_shared/requirement-content";
import {
  drugConditionAlertRules,
  drugPairAlertRules,
  resetUseWarnings,
  validateValueSetUse,
  type ValueSetUse,
  type ValueSetUseOf,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  ANTICOAGULANTS_SET,
  evaluateDrugConditionAlerts,
  evaluateDrugPairAlerts,
  findBleedingConflict,
  ownsDuplicateAnticoagulation,
  type MatchableValueSet,
} from "../../supabase/functions/_shared/safety-alerts-matching";
import { makeFakeDb, type Row } from "./test-support/fake-supabase";

/* ------------------------------------------------------------------ */
/*  Fixtures (codes as in the live data)                               */
/* ------------------------------------------------------------------ */

const ANTICHOL = "SPEHR Inhaled Anticholinergic Bronchodilators";
const NSAID = "SPEHR Non-Aspirin NSAIDs";
const RAAS = "SPEHR ACE Inhibitors and ARBs";
const UTI = "SPEHR Urinary Tract Infection";
const CAP = "SPEHR Community Acquired Pneumonia";
const STROKE = "SPEHR Ischemic Stroke";
const CKD = "SPEHR Chronic Kidney Disease";
const NEPHRO = "SPEHR Nephrotoxic Drugs";

const vs = (name: string, ...codes: Array<[string, string?]>): MatchableValueSet & Row => ({
  id: `vs-${name}`,
  name,
  status: "published",
  codes: codes.map(([code, display]) => ({ code, display })),
});

const SETS: Record<string, MatchableValueSet & Row> = {
  [ANTICHOL]: vs(ANTICHOL, ["69120", "tiotropium"], ["1309404", "ipratropium"], ["274783"]),
  [NSAID]: vs(NSAID, ["5640", "ibuprofen"], ["35827", "ketorolac"], ["140587", "celecoxib"]),
  [RAAS]: vs(RAAS, ["29046", "lisinopril"]),
  [ANTICOAGULANTS]: vs(
    ANTICOAGULANTS,
    ["1364430", "apixaban"],
    ["67108", "enoxaparin"],
    ["5224", "heparin"],
    ["235473", "heparin, porcine"],
  ),
  NSAIDs: vs("NSAIDs", ["5640", "ibuprofen"], ["1191", "aspirin"]),
  [STROKE]: vs(STROKE, ["422504002", "Ischemic stroke (disorder)"]),
  [CKD]: vs(CKD, ["709044004", "Chronic kidney disease"]),
  [NEPHRO]: vs(NEPHRO, ["11124", "vancomycin"]),
  [CAP]: vs(CAP, ["385093006", "Community acquired pneumonia (disorder)"]),
  [UTI]: vs(UTI, ["45816000", "Pyelonephritis (disorder)"]),
};
const sets = (name: string) => SETS[name];

const order = (name: string) => USE_CATALOGUE.find((o) => o.name === name)!;
const valid = (u: unknown): ValueSetUse => {
  const v = validateValueSetUse({ ...(u as Row), enabled: true });
  if (!v.ok) throw new Error(v.reason);
  return v.use;
};
const published = (type: string) => WAVE2_PUBLISHED_USES.filter((u) => u.use_type === type);
const RULE14 = published("drug_pair_alert")[0];
const RULE16 = published("drug_condition_alert")[0];

const pairRules = (...uses: unknown[]) =>
  drugPairAlertRules(uses.map(valid) as ValueSetUseOf<"drug_pair_alert">[]);
const condRules = (...uses: unknown[]) =>
  drugConditionAlertRules(uses.map(valid) as ValueSetUseOf<"drug_condition_alert">[]);
const med = (code: string, name: string, status = "Administered") => ({ code, name, status });

afterEach(() => resetUseWarnings());

/* ------------------------------------------------------------------ */
/*  The catalogue orders                                               */
/* ------------------------------------------------------------------ */

describe("wave 2 catalogue orders", () => {
  // wave 2 step 1 (ranks 18-20); the step 2 lab panels follow them (lab-order-panels.test.ts)
  const W2 = USE_CATALOGUE.filter((o) => o.wave === 2 && o.rank <= 20);

  it("are three, ranked after every wave 1 order, each with a valid use and a search plan", () => {
    expect(W2.map((o) => [o.rank, o.name, o.use.use_type])).toEqual([
      [18, ANTICHOL, "drug_pair_alert"],
      [19, UTI, "order_set_trigger"],
      [20, NSAID, "drug_pair_alert"],
    ]);
    const lastWave1 = Math.max(...USE_CATALOGUE.filter((o) => o.wave === 1).map((o) => o.rank));
    expect(Math.min(...W2.map((o) => o.rank))).toBeGreaterThan(lastWave1);
    for (const o of W2) {
      valid(o.use);
      expect(SEARCH_PLAN_REGISTRY[normText(o.name)], o.name).toEqual(o.search);
      expect(catalogueDependencyRow(o).lookup_mode).toBe(
        o.vocabulary === "RxNorm" ? "drug" : "by_name",
      );
    }
  });

  it("go behind wave 1 under the unchanged cap: nothing of wave 2 is placed while wave 1 fills it", () => {
    expect(CATALOGUE_WIP_CAP).toBe(10);
    const plan = planCatalogueOrders({ deps: [], packets: [], publishedNames: new Set() });
    expect(plan.actions).toHaveLength(10);
    expect(plan.actions.every((a) => a.order.wave === 1)).toBe(true);
    // once wave 1 is published, wave 2 is placed in its own rank order
    const wave1Published = new Set(USE_CATALOGUE.filter((o) => o.wave === 1).map((o) => o.name));
    const next = planCatalogueOrders({ deps: [], packets: [], publishedNames: wave1Published });
    expect(next.actions.map((a) => a.order.name).slice(0, 3)).toEqual([ANTICHOL, UTI, NSAID]);
    // then the step 2 panels, then (cap permitting) the step 3 care gaps and order sets
    expect(next.actions.slice(3, 9).every((a) => a.order.use.use_type === "order_panel")).toBe(
      true,
    );
    expect(next.actions.slice(9).map((a) => a.order.use.use_type)).toEqual(["care_gap"]);
  });

  it("rule 13: inhaled antimuscarinics with themselves, HIGH; glycopyrronium and the live drugs listed", () => {
    expect(order(ANTICHOL).use.config).toMatchObject({
      rule_key: "rule13-duplicate-anticholinergic",
      severity: "HIGH",
      kind: "Drug-Drug",
      a_set: ANTICHOL,
      b_set: ANTICHOL,
      rule_order: 13,
    });
    for (const t of ["Tiotropium", "Ipratropium", "Umeclidinium", "Aclidinium", "Glycopyrronium"])
      expect(order(ANTICHOL).search.terms).toContain(t);
  });

  it("rule 15: non-aspirin NSAIDs x the wave 1 ACE inhibitor/ARB order (not duplicated), HIGH; no aspirin", () => {
    expect(order(NSAID).use.config).toMatchObject({
      rule_key: "rule15-nsaid-raas-aki",
      severity: "HIGH",
      a_set: NSAID,
      b_set: RAAS,
      rule_order: 15,
    });
    expect(USE_CATALOGUE.filter((o) => o.name === RAAS)).toHaveLength(1);
    // the RAAS row keeps its own rule 9 (a set carries one drug_pair_alert row)
    expect(order(RAAS).use.config.rule_key).toBe("rule9-raas-hyperkalaemia");
    const terms = order(NSAID).search.terms.map(normText);
    for (const t of [
      "ibuprofen",
      "naproxen",
      "ketorolac",
      "diclofenac",
      "meloxicam",
      "celecoxib",
      "indomethacin",
    ])
      expect(terms).toContain(t);
    expect(terms.some((t) => /aspirin|acetylsalicylic|salicyl/.test(t))).toBe(false);
  });

  it("UTI: infection-workup trigger, a list of roots (UTI, infective cystitis, pyelonephritis)", () => {
    expect(order(UTI).use).toEqual({
      use_type: "order_set_trigger",
      consumer: "CDS Order Sets",
      value_set_name: UTI,
      config: { order_set_id: "infection-workup", findings_only: false },
    });
    expect(order(UTI).search.shape).toBe("members");
    expect(order(UTI).search.terms).toEqual(
      expect.arrayContaining([
        "Urinary tract infectious disease",
        "Infective cystitis",
        "Pyelonephritis",
      ]),
    );
    expect(order(UTI).search.terms).not.toContain("Cystitis");
  });

  it("rule numbers stay unique across the catalogue and the migration (13-16 new)", () => {
    const keys = [...USE_CATALOGUE.map((o) => o.use), ...WAVE2_PUBLISHED_USES]
      .map((u) => u.config.rule_key)
      .filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length - 1); // only the rule 9 pair shares a key
    const orders = [...USE_CATALOGUE.map((o) => o.use), ...WAVE2_PUBLISHED_USES]
      .filter((u) => u.use_type.startsWith("drug_"))
      .map((u) => u.config.rule_order);
    expect([...new Set(orders)].sort((a, b) => Number(a) - Number(b))).toEqual([
      8, 9, 10, 11, 13, 14, 15, 16,
    ]);
  });
});

/* ------------------------------------------------------------------ */
/*  The bind-published migration                                       */
/* ------------------------------------------------------------------ */

const sql = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261216120000_wave2_bind_published.sql"),
  "utf8",
);
const migrationUses = (): Row[] => {
  const m = sql.match(/\$uses\$([\s\S]*?)\$uses\$/);
  if (!m) throw new Error("uses block not found");
  return JSON.parse(m[1]) as Row[];
};

describe("migration 20261216120000_wave2_bind_published.sql", () => {
  it("is idempotent, never overwrites a tuned use, and skips a row whose sets are not all published", () => {
    expect(sql).toMatch(/ON CONFLICT \(consumer, value_set_name, use_type\) DO NOTHING/);
    expect(sql).not.toMatch(/DO UPDATE/);
    expect(sql).toMatch(/WHERE NOT EXISTS/);
    expect(sql).toMatch(/d\.value_set_id IS NULL/);
    expect(sql).toMatch(/r->'config'->>'condition_set'/);
    expect(sql).toMatch(/v\.status = 'published'/);
    expect(sql).not.toMatch(/\bDELETE\b|\bDROP\b|\bTRUNCATE\b/);
  });

  it("holds exactly the catalogue's three published-set uses, all valid", () => {
    const rows = migrationUses();
    expect(rows).toEqual(WAVE2_PUBLISHED_USES);
    expect(rows.map((r) => [r.consumer, r.value_set_name, r.use_type])).toEqual([
      ["CDS Order Sets", CAP, "order_set_trigger"],
      ["Safety Alerts Engine", ANTICOAGULANTS, "drug_pair_alert"],
      ["Safety Alerts Engine", ANTICOAGULANTS, "drug_condition_alert"],
    ]);
    for (const r of rows) valid(r);
    expect(RULE14.config).toMatchObject({
      severity: "CRITICAL",
      a_set: ANTICOAGULANTS,
      b_set: ANTICOAGULANTS,
    });
    expect(RULE16.config).toMatchObject({
      severity: "HIGH",
      drug_set: ANTICOAGULANTS,
      condition_set: STROKE,
      condition_scope: "encounter",
    });
  });

  it("binds CAP to the CDS consumer (the watcher reads trigger sets as bound there)", () => {
    expect(sql).toMatch(/\('CDS Order Sets', 'SPEHR Community Acquired Pneumonia'\)/);
    expect(sql).toMatch(
      /'CDS Order Sets', 'src\/hooks\/useCdsSuggestionsWatcher\.ts', 'SPEHR Community Acquired Pneumonia'/,
    );
  });
});

/* ------------------------------------------------------------------ */
/*  Validator: condition_scope                                         */
/* ------------------------------------------------------------------ */

describe("drug_condition_alert condition_scope", () => {
  it("defaults to active (the wave 1 rules are unchanged) and accepts encounter", () => {
    expect(condRules(order(NEPHRO).use)[0].conditionScope).toBe("active");
    expect(condRules(RULE16)[0].conditionScope).toBe("encounter");
  });

  it("rejects any other value", () => {
    const v = validateValueSetUse({
      ...RULE16,
      config: { ...RULE16.config, condition_scope: "history" },
    });
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toContain('condition_scope must be "active" or "encounter"');
  });
});

/* ------------------------------------------------------------------ */
/*  Pure evaluators                                                    */
/* ------------------------------------------------------------------ */

describe("rule 13: duplicate inhaled anticholinergic", () => {
  const rules = () => pairRules(order(ANTICHOL).use);
  it("tiotropium with ipratropium fires once, either order", () => {
    const d = evaluateDrugPairAlerts({
      rules: rules(),
      sets,
      meds: [med("69120", "Tiotropium")],
      newOrder: { code: "1309404", name: "Ipratropium" },
    });
    expect(d.map((x) => [x.ruleKey, x.severity, x.triggerCode, x.valueSetNames])).toEqual([
      ["rule13-duplicate-anticholinergic", "HIGH", "ipratropium+tiotropium", [ANTICHOL]],
    ]);
    const standing = evaluateDrugPairAlerts({
      rules: rules(),
      sets,
      meds: [med("69120", "Tiotropium"), med("1309404", "Ipratropium"), med("69120", "Tiotropium")],
    });
    expect(standing.map((x) => x.triggerCode)).toEqual(["ipratropium+tiotropium"]);
  });
  it("a second tiotropium order, or a stopped ipratropium, does not", () => {
    expect(
      evaluateDrugPairAlerts({
        rules: rules(),
        sets,
        meds: [med("69120", "Tiotropium"), med("1309404", "Ipratropium", "discontinued")],
        newOrder: { code: "69120", name: "Tiotropium" },
      }),
    ).toEqual([]);
  });
});

describe("rule 15: non-aspirin NSAID x ACE inhibitor/ARB", () => {
  const rules = () => pairRules(order(NSAID).use);
  it("ibuprofen with lisinopril fires; aspirin with lisinopril does not", () => {
    const d = evaluateDrugPairAlerts({
      rules: rules(),
      sets,
      meds: [med("29046", "Lisinopril"), med("1191", "Aspirin")],
      newOrder: { code: "5640", name: "Ibuprofen" },
    });
    expect(d.map((x) => [x.ruleKey, x.triggerCode, x.valueSetNames])).toEqual([
      ["rule15-nsaid-raas-aki", "ibuprofen+lisinopril", [NSAID, RAAS]],
    ]);
    expect(
      evaluateDrugPairAlerts({
        rules: rules(),
        sets,
        meds: [med("29046", "Lisinopril")],
        newOrder: { code: "1191", name: "Aspirin" },
      }),
    ).toEqual([]);
  });
  it("is silent until the wave 1 ACE inhibitor/ARB set is published", () => {
    expect(
      evaluateDrugPairAlerts({
        rules: rules(),
        sets: (n) => (n === RAAS ? undefined : SETS[n]),
        meds: [med("29046", "Lisinopril")],
        newOrder: { code: "5640", name: "Ibuprofen" },
      }),
    ).toEqual([]);
  });
});

describe("rule 14: duplicate anticoagulation, and Rule 2 leaving that case to it", () => {
  const rules = () => pairRules(RULE14);
  it("apixaban on top of heparin or enoxaparin fires, CRITICAL", () => {
    const d = evaluateDrugPairAlerts({
      rules: rules(),
      sets,
      meds: [med("5224", "Heparin"), med("67108", "Enoxaparin")],
      newOrder: { code: "1364430", name: "Apixaban" },
    });
    expect(d.map((x) => [x.ruleKey, x.severity, x.triggerCode])).toEqual([
      ["rule14-duplicate-anticoagulant", "CRITICAL", "apixaban+heparin"],
      ["rule14-duplicate-anticoagulant", "CRITICAL", "apixaban+enoxaparin"],
    ]);
  });
  it("heparin under two codes (5224, 235473) is one drug, as in Rule 2", () => {
    const meds = [med("235473", "Heparin")];
    const newOrder = { code: "5224", name: "Heparin" };
    expect(evaluateDrugPairAlerts({ rules: rules(), sets, meds, newOrder })).toEqual([]);
    expect(
      findBleedingConflict({
        code: newOrder.code,
        name: newOrder.name,
        anticoags: SETS[ANTICOAGULANTS],
        nsaids: SETS.NSAIDs,
        meds,
      }),
    ).toBeNull();
    // standing check over every current order: the same
    expect(
      evaluateDrugPairAlerts({
        rules: rules(),
        sets,
        meds: [med("235473", "Heparin"), med("5224", "heparin sodium")],
      }),
    ).toEqual([]);
  });
  it("ownsDuplicateAnticoagulation: only a rule pairing Anticoagulants with itself", () => {
    expect(ANTICOAGULANTS_SET).toBe(ANTICOAGULANTS);
    expect(ownsDuplicateAnticoagulation(rules())).toBe(true);
    expect(ownsDuplicateAnticoagulation(pairRules(order(NSAID).use, order(ANTICHOL).use))).toBe(
      false,
    );
    expect(ownsDuplicateAnticoagulation([])).toBe(false);
  });
  it("Rule 2 with nsaidOnly: a new anticoagulant conflicts with an NSAID only; a new NSAID as before", () => {
    const base = { anticoags: SETS[ANTICOAGULANTS], nsaids: SETS.NSAIDs, nsaidOnly: true };
    expect(
      findBleedingConflict({
        ...base,
        code: "1364430",
        name: "Apixaban",
        meds: [med("5224", "Heparin")],
      }),
    ).toBeNull();
    expect(
      findBleedingConflict({
        ...base,
        code: "1364430",
        name: "Apixaban",
        meds: [med("5224", "Heparin"), med("5640", "Ibuprofen")],
      }),
    ).toEqual({ name: "Ibuprofen", code: "5640", kind: "nsaid" });
    expect(
      findBleedingConflict({
        ...base,
        code: "5640",
        name: "Ibuprofen",
        meds: [med("5224", "Heparin")],
      }),
    ).toEqual({ name: "Heparin", code: "5224", kind: "anticoag" });
    // without the flag: unchanged
    expect(
      findBleedingConflict({
        ...base,
        nsaidOnly: false,
        code: "1364430",
        name: "Apixaban",
        meds: [med("5224", "Heparin")],
      }),
    ).toEqual({ name: "Heparin", code: "5224", kind: "anticoag" });
  });
});

describe("rule 16: anticoagulant while an ischaemic stroke is current", () => {
  const stroke = { code: "422504002", display: "" };
  it("fires on an encounter diagnosis or admission code, not on a stroke only in the history", () => {
    const d = evaluateDrugConditionAlerts({
      rules: condRules(RULE16),
      sets,
      orders: [med("1364430", "Apixaban")],
      conditions: [stroke],
      encounterConditions: [stroke],
    });
    expect(
      d.map((x) => [x.ruleKey, x.severity, x.triggerCode, x.triggerDisplay, x.valueSetNames]),
    ).toEqual([
      [
        "rule16-anticoagulant-acute-stroke",
        "HIGH",
        "apixaban",
        "Apixaban with Ischemic stroke (disorder)",
        [ANTICOAGULANTS, STROKE],
      ],
    ]);
    // the stroke is an active condition row, but medical history: not current for this rule
    expect(
      evaluateDrugConditionAlerts({
        rules: condRules(RULE16),
        sets,
        orders: [med("1364430", "Apixaban")],
        conditions: [stroke],
        encounterConditions: [],
      }),
    ).toEqual([]);
    // no encounter list given: an encounter rule is silent
    expect(
      evaluateDrugConditionAlerts({
        rules: condRules(RULE16),
        sets,
        orders: [med("1364430", "Apixaban")],
        conditions: [stroke],
      }),
    ).toEqual([]);
  });
  it("an active-scope rule (wave 1 CKD) still reads every active condition", () => {
    const d = evaluateDrugConditionAlerts({
      rules: condRules(order(NEPHRO).use, RULE16),
      sets,
      orders: [med("11124", "Vancomycin"), med("1364430", "Apixaban")],
      conditions: [{ code: "709044004", display: "CKD" }, stroke],
      encounterConditions: [],
    });
    expect(d.map((x) => x.ruleKey)).toEqual(["rule10-nephrotoxic-ckd"]);
  });
});

/* ------------------------------------------------------------------ */
/*  The engine and the CDS watcher on a fake database                  */
/* ------------------------------------------------------------------ */

const h = vi.hoisted(() => ({
  db: null as null | ReturnType<typeof import("./test-support/fake-supabase").makeFakeDb>,
  bound: {} as Record<string, string[]>,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (t: string) => h.db!.from(t),
    rpc: () => Promise.resolve({ data: null, error: null }),
  },
}));
vi.mock("@/lib/value-set-registry", () => ({
  loadPublishedValueSetsForConsumer: vi.fn(async (key: { consumer?: string }) =>
    (h.bound[key.consumer ?? ""] ?? []).map((n) => ({ value_set_name: n, row: SETS[n] })),
  ),
  requestTerminologyUpdate: vi.fn(async () => null),
}));

const ADMIT = "2000-01-01T00:00:00Z";
const patient = (mrn: string, extra: Row = {}): Row => ({
  mrn,
  name: `Patient ${mrn}`,
  facility_name: "SPEHR General",
  status: "Admitted",
  admission_time: ADMIT,
  snomed_codes: [],
  ...extra,
});
const mo = (id: string, mrn: string, code: string, name: string, status = "Administered"): Row => ({
  id,
  patient_mrn: mrn,
  rxnorm_code: code,
  medication_name: name,
  status,
});
/** Live-like uses: the wave 1 rows already in the table plus what this step adds. */
const WAVE2_ROWS = [
  order(NEPHRO).use,
  order(ANTICHOL).use,
  order(NSAID).use,
  ...WAVE2_PUBLISHED_USES,
].map((u) => ({ ...u, enabled: true }));

function seed(useRows: Row[], over: Record<string, Row[]> = {}) {
  h.bound = {
    "Safety Alerts Engine": [ANTICOAGULANTS, "NSAIDs", STROKE, NEPHRO, ANTICHOL, NSAID],
    "CDS Order Sets": [CAP, UTI],
  };
  h.db = makeFakeDb({
    value_set_uses: useRows,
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
const alerts = () => h.db!.tables.clinical_safety_alerts;
// fresh module caches (uses, sets, order-set triggers) for every test
beforeEach(() => vi.resetModules());

describe("engine: duplicate anticoagulation at order time", () => {
  it("with rule 14 bound: apixaban on heparin raises rule 14 only (not Rule 2 as well) and holds the order", async () => {
    const { runMedicationOrderRules } = await import("./safety-alerts-engine");
    seed(WAVE2_ROWS, {
      patients: [patient("A1")],
      medication_orders: [
        mo("mo-h", "A1", "5224", "Heparin"),
        mo("mo-a", "A1", "1364430", "Apixaban", "PENDING_PHARMACY"),
      ],
    });
    const evt = {
      mrn: "A1",
      rxnorm_code: "1364430",
      medication_name: "Apixaban",
      medication_order_id: "mo-a",
    };
    await runMedicationOrderRules(evt);
    expect(
      alerts().map((a) => [a.rule_id, a.kind, a.drug, a.drug_b, a.medication_order_id]),
    ).toEqual([["rule14-duplicate-anticoagulant", "Drug-Drug", "Apixaban", "Heparin", "mo-a"]]);
    expect(alerts()[0].family).toContain("[rule14-duplicate-anticoagulant:apixaban+heparin]");
    expect(h.db!.tables.medication_orders.find((m) => m.id === "mo-a")!.status).toBe(
      "HELD_SAFETY_REVIEW",
    );
    await runMedicationOrderRules(evt);
    expect(alerts()).toHaveLength(1);
  });

  it("without rule 14: Rule 2 fires for the anticoagulant pair exactly as before", async () => {
    const { runMedicationOrderRules } = await import("./safety-alerts-engine");
    seed(
      [order(NEPHRO).use].map((u) => ({ ...u, enabled: true })),
      {
        patients: [patient("A2")],
        medication_orders: [mo("mo-h", "A2", "5224", "Heparin")],
      },
    );
    await runMedicationOrderRules({
      mrn: "A2",
      rxnorm_code: "1364430",
      medication_name: "Apixaban",
    });
    expect(alerts().map((a) => [a.rule_id, a.drug, a.drug_b])).toEqual([
      ["rule2-anticoag-bleed", "Apixaban", "Heparin"],
    ]);
  });

  it("with rule 14 bound: an anticoagulant with an NSAID is still Rule 2", async () => {
    const { runMedicationOrderRules } = await import("./safety-alerts-engine");
    seed(WAVE2_ROWS, {
      patients: [patient("A3")],
      medication_orders: [mo("mo-a", "A3", "1364430", "Apixaban")],
    });
    await runMedicationOrderRules({ mrn: "A3", rxnorm_code: "5640", medication_name: "Ibuprofen" });
    expect(alerts().map((a) => a.rule_id)).toEqual(["rule2-anticoag-bleed"]);
  });

  it("heparin re-ordered under its other code raises nothing", async () => {
    const { runMedicationOrderRules } = await import("./safety-alerts-engine");
    seed(WAVE2_ROWS, {
      patients: [patient("A4")],
      medication_orders: [mo("mo-h", "A4", "235473", "Heparin")],
    });
    await runMedicationOrderRules({ mrn: "A4", rxnorm_code: "5224", medication_name: "Heparin" });
    expect(alerts()).toEqual([]);
  });
});

describe("engine: standing rules on runConditionRules", () => {
  it("anticoagulant with a stroke on the admission codes raises rule 16; duplicate inhalers raise rule 13", async () => {
    const { runConditionRules } = await import("./safety-alerts-engine");
    seed(WAVE2_ROWS, {
      patients: [patient("S1", { snomed_codes: ["422504002"] })],
      medication_orders: [
        mo("m1", "S1", "67108", "Enoxaparin"),
        mo("m2", "S1", "69120", "Tiotropium"),
        mo("m3", "S1", "1309404", "Ipratropium"),
      ],
    });
    await runConditionRules("S1");
    const drug = alerts().filter((a) => /^rule1[3-6]-/.test(a.rule_id));
    expect(drug.map((a) => [a.rule_id, a.drug, a.medication_order_id]).sort()).toEqual(
      [
        ["rule13-duplicate-anticholinergic", "Tiotropium", null],
        ["rule16-anticoagulant-acute-stroke", "Enoxaparin", null],
      ].sort(),
    );
    const r16 = drug.find((a) => a.rule_id.startsWith("rule16"))!;
    expect(r16.family).toContain("(Enoxaparin with Ischemic stroke (disorder))");
  });

  it("an encounter-diagnosis stroke row fires rule 16; a medical-history stroke does not (CKD history still fires rule 10)", async () => {
    const { runConditionRules } = await import("./safety-alerts-engine");
    seed(WAVE2_ROWS, {
      patients: [patient("S2"), patient("S3")],
      conditions: [
        {
          mrn: "S2",
          snomed_code: "422504002",
          snomed_display: "Ischemic stroke",
          category: "encounter-diagnosis",
          clinical_status: "active",
        },
        {
          mrn: "S3",
          snomed_code: "422504002",
          snomed_display: "Ischemic stroke",
          category: "medical-history",
          clinical_status: "active",
        },
        {
          mrn: "S3",
          snomed_code: "709044004",
          snomed_display: "CKD",
          category: "medical-history",
          clinical_status: "active",
        },
      ],
      medication_orders: [
        mo("m1", "S2", "1364430", "Apixaban"),
        mo("m2", "S3", "1364430", "Apixaban"),
        mo("m3", "S3", "11124", "Vancomycin"),
      ],
    });
    // CKD is read from the library by name (as in wave 1)
    await runConditionRules("S2");
    await runConditionRules("S3");
    const drug = alerts()
      .filter((a) => /^rule1[0-6]-/.test(a.rule_id))
      .map((a) => [a.mrn, a.rule_id]);
    expect(drug).toEqual([
      ["S2", "rule16-anticoagulant-acute-stroke"],
      ["S3", "rule10-nephrotoxic-ckd"],
    ]);
  });

  it("standing duplicate anticoagulants raise rule 14 once", async () => {
    const { runConditionRules } = await import("./safety-alerts-engine");
    seed(WAVE2_ROWS, {
      patients: [patient("S4")],
      medication_orders: [
        mo("m1", "S4", "5224", "Heparin"),
        mo("m2", "S4", "1364430", "Apixaban"),
        mo("m3", "S4", "235473", "Heparin"),
      ],
    });
    await runConditionRules("S4");
    await runConditionRules("S4");
    expect(alerts().map((a) => a.rule_id)).toEqual(["rule14-duplicate-anticoagulant"]);
  });
});

describe("CDS watcher: CAP and UTI suggest the infection workup", () => {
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
  const saved = (mrn: string) =>
    (JSON.parse(store.get(`spehr.cds.suggestions.${mrn}`) ?? "null")?.suggestions ?? []).map(
      (s: Row) => [s.id, s.triggerCode],
    );

  it("CAP on the admission codes (bound by the migration)", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    seed(WAVE2_ROWS, { patients: [patient("C1", { snomed_codes: ["385093006"] })] });
    await processCdsForMrn("C1");
    expect(saved("C1")).toEqual([["infection-workup", "385093006"]]);
  });

  it("pyelonephritis as an encounter diagnosis, once the UTI order is imported (its use row wired)", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    seed([...WAVE2_ROWS, { ...order(UTI).use, enabled: true }], {
      patients: [patient("C2")],
      conditions: [
        {
          mrn: "C2",
          snomed_code: "45816000",
          category: "encounter-diagnosis",
          clinical_status: "active",
        },
      ],
    });
    await processCdsForMrn("C2");
    expect(saved("C2")).toEqual([["infection-workup", "45816000"]]);
  });

  it("no CAP use row: CAP alone suggests nothing (as today)", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    seed(
      [order(NEPHRO).use].map((u) => ({ ...u, enabled: true })),
      {
        patients: [patient("C3", { snomed_codes: ["385093006"] })],
      },
    );
    await processCdsForMrn("C3");
    expect(saved("C3")).toEqual([]);
  });
});
