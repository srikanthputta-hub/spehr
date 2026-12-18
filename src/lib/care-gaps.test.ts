/**
 * Wave 2, step 3: care gaps and data-defined order sets (docs/use-catalogue/wave2.md).
 *   - the `care_gap` and `order_set_suggestion` use kinds (TS validation, the migration's SQL, the seed rows);
 *   - the catalogue orders (ranks 27-34) and the seven order sets' items (only codes the app can order);
 *   - the care-gap evaluator and loader (pure, and on a fake client);
 *   - data order sets (definitions, matching, item lines);
 *   - the CDS watcher on a fake database: data order sets and care gaps become suggestions once per admission and are
 *     written to cds_suggestions; the built-in order sets are stored as before and written there too;
 *   - the Preventive / Screening rows, the chart's CDS button text, and the order-panel picker skipping care-gap sets.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUILT_IN_ORDER_SET_IDS,
  careGapRules,
  describeUseSpec,
  readValueSetUses,
  resetUseWarnings,
  validateValueSetUse,
  type ValueSetUseOf,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  CARE_GAPS,
  DATA_ORDER_SETS,
  STATINS,
  USE_CATALOGUE,
  WAVE2_PUBLISHED_USES,
  WAVE2_STEP3_SEEDED_USES,
} from "../../supabase/functions/_shared/use-catalogue";
import {
  CATALOGUE_WIP_CAP,
  catalogueDependencyRow,
  planCatalogueOrders,
} from "../../supabase/functions/_shared/catalogue-orders";
import {
  SEARCH_PLAN_REGISTRY,
  isLoincCodeTerm,
  normText,
  planSearch,
} from "../../supabase/functions/_shared/requirement-content";
import { contentRequirementOf } from "../../supabase/functions/_shared/requirement-packets";
import {
  CARE_GAPS_CONSUMER,
  STATIC_SCREENING_ROWS,
  careGapSuggestion,
  cdsButtonLabel,
  evaluateCareGaps,
  gapOrdersOf,
  loadCareGapsForMrn,
  orderCountsForGap,
  orderSourcesFor,
  screeningRows,
  shortGapLabel,
  type CareGapResult,
  type CareGapSet,
} from "./care-gaps";
import {
  ORDER_SETS,
  dataOrderSetsFrom,
  matchDataOrderSets,
  orderSetItemLine,
} from "./cds-order-sets";
import { LAB_LOINC } from "./lab-loinc-map";
import { buildOrderPanels, type PanelSetRow } from "./order-panels";
import { makeFakeDb, type Row } from "./test-support/fake-supabase";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");
const valid = (u: unknown) => {
  const v = validateValueSetUse({ ...(u as object), enabled: true });
  if (!v.ok) throw new Error(v.reason);
  return v.use;
};

const GAP = {
  gap_key: "statin-acs",
  message: "No statin after acute coronary syndrome — start atorvastatin",
  severity: "MODERATE",
  condition_set: "SPEHR Acute Coronary Syndrome",
  expected_set: "SPEHR Statins",
  lookback_days: 365,
  rule_order: 10,
};
const gapRow = (config: Record<string, unknown>, name = "SPEHR Statins") => ({
  consumer: CARE_GAPS_CONSUMER,
  value_set_name: name,
  use_type: "care_gap",
  config,
  enabled: true,
});
const OSS = {
  order_set_id: "pulmonary-embolism",
  label: "🔴 Acute Pulmonary Embolism — PE order set suggested",
  severity: "red",
  findings_only: false,
  items: [
    { kind: "imaging", code: "169070004", display: "CT chest", priority: "STAT" },
    { kind: "nursing", display: "Continuous SpO2 monitoring" },
  ],
};
const ossRow = (config: Record<string, unknown>, name = "SPEHR Acute Pulmonary Embolism") => ({
  consumer: "CDS Order Sets",
  value_set_name: name,
  use_type: "order_set_suggestion",
  config,
  enabled: true,
});

afterEach(() => resetUseWarnings());

/* ------------------------------------------------------------------ */
/*  The use kinds                                                      */
/* ------------------------------------------------------------------ */

describe("care_gap use kind", () => {
  it("accepts a row owned by either set it names and describes it for the board", () => {
    expect(validateValueSetUse(gapRow(GAP)).ok).toBe(true);
    expect(validateValueSetUse(gapRow(GAP, "SPEHR Acute Coronary Syndrome")).ok).toBe(true);
    expect(validateValueSetUse(gapRow({ ...GAP, condition_scope: "encounter" })).ok).toBe(true);
    expect(describeUseSpec({ ...gapRow(GAP), use_type: "care_gap", config: GAP } as never)).toBe(
      "MODERATE care gap (statin-acs: SPEHR Acute Coronary Syndrome without SPEHR Statins in 365 d)",
    );
  });

  it.each([
    [{ gap_key: "Statin ACS" }, /gap_key/],
    [{ message: "x".repeat(301) }, /message/],
    [{ severity: "CRITICAL" }, /severity/],
    [{ condition_set: "" }, /condition_set/],
    [{ expected_set: undefined }, /expected_set/],
    [{ lookback_days: 0 }, /lookback_days/],
    [{ lookback_days: 3651 }, /lookback_days/],
    [{ lookback_days: "30" }, /lookback_days/],
    [{ rule_order: -1 }, /rule_order/],
    [{ condition_scope: "history" }, /condition_scope/],
  ])("rejects %o", (patch, why) => {
    const v = validateValueSetUse(gapRow({ ...GAP, ...patch }));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(why);
  });

  it("rejects a row that belongs to neither of its sets", () => {
    const v = validateValueSetUse(gapRow(GAP, "Anticoagulants"));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/belong to its condition_set or expected_set/);
  });

  it("rules come in rule order, one per gap key, scope active by default", () => {
    const rules = careGapRules([
      valid(gapRow({ ...GAP, rule_order: 20 })),
      valid(gapRow({ ...GAP, gap_key: "a", rule_order: 5, condition_scope: "encounter" })),
      valid(gapRow({ ...GAP, rule_order: 30, message: "later duplicate" })),
    ] as ValueSetUseOf<"care_gap">[]);
    expect(rules.map((r) => [r.gapKey, r.conditionScope, r.message])).toEqual([
      ["a", "encounter", GAP.message],
      ["statin-acs", "active", GAP.message],
    ]);
  });
});

describe("order_set_suggestion use kind", () => {
  it("accepts a well-formed row and describes it", () => {
    expect(validateValueSetUse(ossRow(OSS)).ok).toBe(true);
    expect(describeUseSpec({ ...ossRow(OSS), config: OSS } as never)).toBe(
      'order set "pulmonary-embolism" (2 items)',
    );
  });

  it.each([
    [{ order_set_id: "PE set" }, /order_set_id/],
    [{ order_set_id: "acs" }, /built-in/],
    [{ order_set_id: "septic-shock" }, /built-in/],
    [{ label: "" }, /label/],
    [{ severity: "HIGH" }, /severity/],
    [{ findings_only: "no" }, /findings_only/],
    [{ items: [] }, /items/],
    [{ items: Array(13).fill({ kind: "nursing", display: "x" }) }, /items/],
    [{ items: ["CT chest"] }, /items\[0\] must be an object/],
    [{ items: [{ kind: "consult", display: "x" }] }, /kind/],
    [{ items: [{ kind: "lab", display: "Glucose" }] }, /code/],
    [{ items: [{ kind: "med", code: "1 191", display: "Aspirin" }] }, /code/],
    [{ items: [{ kind: "med", code: "1191", display: "x".repeat(121) }] }, /display/],
    [{ items: [{ kind: "med", code: "1191", display: "Aspirin", dose: "" }] }, /dose/],
  ])("rejects %o", (patch, why) => {
    const v = validateValueSetUse(ossRow({ ...OSS, ...patch }));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(why);
  });

  it("the built-in ids are exactly the four built-in order sets", () => {
    expect([...BUILT_IN_ORDER_SET_IDS].sort()).toEqual(Object.keys(ORDER_SETS).sort());
  });
});

/* ------------------------------------------------------------------ */
/*  The migrations                                                     */
/* ------------------------------------------------------------------ */

describe("migration 20261217100000_value_set_uses_care_gaps.sql", () => {
  const sql = read("../../supabase/migrations/20261217100000_value_set_uses_care_gaps.sql");
  const base = read("../../supabase/migrations/20261216140000_value_set_uses_order_panel.sql");
  const drug = read("../../supabase/migrations/20261216100000_value_set_uses_drug_rules.sql");
  const fn = (src: string, name: string) => {
    const at = src.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
    return src.slice(at, src.indexOf("$$;", at) + 3);
  };

  it("widens the type check, validates both configs, owns care gaps, and lets Finish in SPEHR wire them", () => {
    expect(sql).toMatch(/DROP CONSTRAINT IF EXISTS value_set_uses_use_type_check/);
    expect(sql).toMatch(
      /'drug_pair_alert', 'drug_condition_alert', 'order_panel', 'care_gap', 'order_set_suggestion'\)\);/,
    );
    const cfg = fn(sql, "value_set_use_config_valid");
    expect(cfg).toMatch(/WHEN 'care_gap' THEN[\s\S]*IN \('INFO', 'MODERATE', 'HIGH'\)/);
    expect(cfg).toMatch(/BETWEEN 1 AND 3650/);
    expect(cfg).toMatch(
      /WHEN 'order_set_suggestion' THEN[\s\S]*NOT IN \('sepsis-bundle', 'acs', 'septic-shock', 'infection-workup'\)/,
    );
    expect(cfg).toMatch(/jsonb_array_length\(c->'items'\) BETWEEN 1 AND 12/);
    expect(fn(sql, "value_set_use_owner_valid")).toMatch(
      /WHEN 'care_gap' THEN btrim\(p_name\) IN \(btrim\(coalesce\(c->>'condition_set', ''\)\), btrim\(coalesce\(c->>'expected_set', ''\)\)\)/,
    );
    expect(fn(sql, "packet_link_use")).toMatch(
      /'drug_pair_alert', 'drug_condition_alert', 'order_panel', 'care_gap',\s*'order_set_suggestion'\) THEN/,
    );
  });

  it("keeps every existing kind and the rest of each function exactly as before", () => {
    const stripCfg = (s: string) =>
      s.replace(/\n {4}WHEN 'care_gap' THEN[\s\S]*?(?=\n {4}ELSE\n)/, "");
    expect(stripCfg(fn(sql, "value_set_use_config_valid"))).toBe(
      fn(base, "value_set_use_config_valid"),
    );
    expect(
      fn(sql, "packet_link_use").replace(
        ", 'care_gap',\n                           'order_set_suggestion')",
        ")",
      ),
    ).toBe(fn(base, "packet_link_use"));
    // the owner check is the drug-rules one (live today) plus the care_gap line
    expect(
      fn(sql, "value_set_use_owner_valid").replace(/\n {4}WHEN 'care_gap' THEN[^\n]*/, ""),
    ).toBe(fn(drug, "value_set_use_owner_valid"));
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.packet_link_use/);
  });

  it("writes no data", () => {
    // (packet_link_use's body inserts when a packet is finished; nothing runs at migration time)
    expect(sql).not.toMatch(
      /INSERT INTO public\.value_set_uses \(consumer, value_set_name, use_type, config, enabled, notes\)/,
    );
    expect(sql).not.toMatch(/\bUPDATE public\./);
    expect(sql).not.toMatch(/DELETE FROM/);
  });
});

describe("seed 20261217110000_wave2_care_gaps_seed.sql", () => {
  const sql = read("../../supabase/migrations/20261217110000_wave2_care_gaps_seed.sql");
  const json = JSON.parse(sql.slice(sql.indexOf("$uses$") + 6, sql.lastIndexOf("$uses$")));

  it("holds exactly WAVE2_STEP3_SEEDED_USES, each valid", () => {
    expect(json).toEqual(WAVE2_STEP3_SEEDED_USES.map((u) => ({ ...u })));
    for (const u of WAVE2_STEP3_SEEDED_USES) valid(u);
  });

  it("only inserts uses, never overwriting one", () => {
    expect(sql).toMatch(/ON CONFLICT \(consumer, value_set_name, use_type\) DO NOTHING;/);
    expect(sql).not.toMatch(/\bUPDATE public\./);
    expect(sql).not.toMatch(/DELETE FROM/);
    expect(sql).not.toMatch(/INSERT INTO public\.value_set_dependencies/);
  });

  it("no seeded row is carried by a catalogue order too (one row per set, consumer and kind)", () => {
    const key = (u: { consumer: string; value_set_name: string; use_type: string }) =>
      `${u.consumer}|${u.value_set_name}|${u.use_type}`;
    const all = [
      ...USE_CATALOGUE.map((o) => key(o.use)),
      ...WAVE2_PUBLISHED_USES.map(key),
      ...WAVE2_STEP3_SEEDED_USES.map(key),
    ];
    expect(new Set(all).size).toBe(all.length);
  });
});

/* ------------------------------------------------------------------ */
/*  Catalogue orders and order-set items                               */
/* ------------------------------------------------------------------ */

const STEP3 = USE_CATALOGUE.filter((o) => o.wave === 2 && o.rank >= 27);

/** LOINC's mod-10 check digit. */
function loincCheckDigitOk(code: string): boolean {
  const m = /^([0-9]{1,7})-([0-9])$/.exec(code);
  if (!m) return false;
  let sum = 0;
  m[1]
    .split("")
    .reverse()
    .map(Number)
    .forEach((d, i) => {
      const v = i % 2 === 0 ? d * 2 : d;
      sum += v > 9 ? v - 9 : v;
    });
  return (10 - (sum % 10)) % 10 === Number(m[2]);
}

describe("wave 2 step 3 catalogue orders", () => {
  it("are the eight of the inventory, ranked after every earlier order, each with a valid use", () => {
    expect(STEP3.map((o) => [o.rank, o.name, o.use.use_type])).toEqual([
      [27, "SPEHR Statins", "care_gap"],
      [28, "SPEHR Hemoglobin A1c Tests", "care_gap"],
      [29, "SPEHR Cardiac Troponin Tests", "care_gap"],
      [30, "SPEHR Serum Lactate Tests", "care_gap"],
      [31, "SPEHR Atrial Fibrillation with Rapid Ventricular Response", "order_set_suggestion"],
      [32, "SPEHR Acute Exacerbation of COPD", "order_set_suggestion"],
      [33, "SPEHR Gastrointestinal Hemorrhage", "order_set_suggestion"],
      [34, "SPEHR Anaphylaxis", "order_set_suggestion"],
    ]);
    const earlier = USE_CATALOGUE.filter((o) => o.wave <= 2 && !STEP3.includes(o));
    expect(Math.min(...STEP3.map((o) => o.rank))).toBeGreaterThan(
      Math.max(...earlier.map((o) => o.rank)),
    );
    for (const o of STEP3) {
      expect(o.use.value_set_name).toBe(o.name);
      valid(o.use);
    }
  });

  it("care gaps belong to their expected set; condition sets are published sets or catalogue orders", () => {
    const published = [
      "Type 2 diabetes mellitus",
      "Sepsis Indicators",
      "SPEHR Ischemic Stroke",
      "SPEHR Atrial Fibrillation",
    ];
    const ordered = new Set(USE_CATALOGUE.map((o) => o.name));
    const gaps = [...STEP3.map((o) => o.use), ...WAVE2_STEP3_SEEDED_USES].filter(
      (u) => u.use_type === "care_gap",
    );
    expect(gaps.map((u) => u.config.gap_key)).toEqual([
      "statin-acs",
      "hba1c-diabetes",
      "troponin-acs",
      "lactate-sepsis",
      "statin-ischemic-stroke",
      "anticoagulation-af",
    ]);
    for (const u of gaps) {
      const c = u.config as Record<string, string>;
      for (const n of [c.condition_set, c.expected_set])
        expect(published.includes(n) || ordered.has(n) || n === "Anticoagulants", n).toBe(true);
      expect(u.consumer).toBe(CARE_GAPS);
    }
    for (const o of STEP3.filter((x) => x.use.use_type === "care_gap"))
      expect(o.use.config.expected_set).toBe(o.name);
    // both statin gaps look for the same set
    expect(gaps.filter((u) => u.config.expected_set === STATINS)).toHaveLength(2);
  });

  it("are placed with the right lookup (drug, lab, by name) and carry their search plans", () => {
    for (const o of STEP3) {
      const dep = catalogueDependencyRow(o, "d1");
      expect(dep.lookup_mode).toBe(
        o.vocabulary === "RxNorm" ? "drug" : o.vocabulary === "LOINC" ? "lab" : "by_name",
      );
      expect(SEARCH_PLAN_REGISTRY[normText(o.name)]).toEqual(o.search);
      expect(planSearch(contentRequirementOf(dep))).toMatchObject({
        vocabulary: o.vocabulary,
        source: "registry",
        terms: o.search.terms,
      });
      if (o.vocabulary === "LOINC")
        for (const t of o.search.terms) {
          expect(isLoincCodeTerm(t), t).toBe(true);
          expect(loincCheckDigitOk(t), t).toBe(true);
        }
    }
    // the lactate list holds the live code, not the malformed one the lab map used to carry
    const lactate = STEP3.find((o) => o.name === "SPEHR Serum Lactate Tests")!;
    expect(lactate.search.terms).toContain("2524-7");
    expect(lactate.search.terms).not.toContain("2519-9");
  });

  it("go behind every earlier order under the unchanged cap", () => {
    expect(CATALOGUE_WIP_CAP).toBe(10);
    const earlier = new Set(USE_CATALOGUE.filter((o) => !STEP3.includes(o)).map((o) => o.name));
    expect(
      planCatalogueOrders({ deps: [], packets: [], publishedNames: new Set() }).actions.some((a) =>
        STEP3.includes(a.order),
      ),
    ).toBe(false);
    const next = planCatalogueOrders({ deps: [], packets: [], publishedNames: earlier });
    // (wave 3 orders follow, up to the cap)
    expect(next.actions.map((a) => a.order.name).slice(0, STEP3.length)).toEqual(
      STEP3.map((o) => o.name),
    );
  });
});

describe("the seven data order sets", () => {
  const formulary = new Set(
    [
      ...read("../../supabase/migrations/20261207170000_formulary_seed.sql").matchAll(
        /^\s+\('(\d+)', '/gm,
      ),
    ].map((m) => m[1]),
  );
  const radiology = new Set(
    [...read("../components/physician/RadiologyOrderPanel.tsx").matchAll(/snomed: "(\d+)"/g)].map(
      (m) => m[1],
    ),
  );
  const labs = new Set(LAB_LOINC.map((l) => l.code));

  it("are the inventory's seven, each a valid use", () => {
    expect(Object.keys(DATA_ORDER_SETS).sort()).toEqual(
      [
        "acute-ischemic-stroke",
        "af-rapid-ventricular-response",
        "anaphylaxis",
        "copd-exacerbation",
        "dka-hhs",
        "gi-bleed",
        "pulmonary-embolism",
      ].sort(),
    );
    const uses = [...STEP3.map((o) => o.use), ...WAVE2_STEP3_SEEDED_USES].filter(
      (u) => u.use_type === "order_set_suggestion",
    );
    expect(uses.map((u) => u.config.order_set_id).sort()).toEqual(
      Object.keys(DATA_ORDER_SETS).sort(),
    );
    for (const u of uses) valid(u);
  });

  it("order only codes the app can order: formulary drugs, mapped lab tests, catalogue imaging", () => {
    expect(formulary.size).toBeGreaterThan(40);
    expect(radiology.size).toBe(8);
    for (const [id, d] of Object.entries(DATA_ORDER_SETS)) {
      expect(d.items.length, id).toBeLessThanOrEqual(12);
      for (const it of d.items) {
        const where = `${id}: ${it.display}`;
        if (it.kind === "med") expect(formulary.has(it.code!), where).toBe(true);
        if (it.kind === "lab") expect(labs.has(it.code!), where).toBe(true);
        if (it.kind === "imaging") expect(radiology.has(it.code!), where).toBe(true);
        if (it.kind === "nursing") expect(it.code, where).toBeUndefined();
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/*  The evaluator                                                      */
/* ------------------------------------------------------------------ */

const NOW = "2026-12-17T12:00:00.000Z";
const SET = (name: string, codes: string[], vocabulary: string): CareGapSet => ({
  name,
  vocabulary,
  codes: codes.map((code) => ({ code, display: `${name} ${code}` })),
});
const SETS: Record<string, CareGapSet> = {
  "SPEHR Acute Coronary Syndrome": SET("SPEHR Acute Coronary Syndrome", ["394659003"], "SNOMED CT"),
  "SPEHR Statins": SET("SPEHR Statins", ["83367", "301542"], "RxNorm"),
  "Type 2 diabetes mellitus": SET("Type 2 diabetes mellitus", ["44054006"], "SNOMED CT"),
  "SPEHR Hemoglobin A1c Tests": SET("SPEHR Hemoglobin A1c Tests", ["4548-4"], "LOINC"),
};
const sets = (n: string) => SETS[n];
const rules = (...cfgs: Array<Record<string, unknown>>) =>
  careGapRules(
    cfgs.map((c) => valid(gapRow(c, String(c.expected_set)))) as ValueSetUseOf<"care_gap">[],
  );
const ACS_GAP = rules(GAP);
const acs = { code: "394659003", display: "" };

describe("evaluateCareGaps", () => {
  const run = (over: Partial<Parameters<typeof evaluateCareGaps>[0]>) =>
    evaluateCareGaps({
      rules: ACS_GAP,
      sets,
      conditions: [acs],
      encounterConditions: [],
      orders: [],
      nowIso: NOW,
      ...over,
    });

  it("an ACS patient with no statin order has an open gap, named by the set's display", () => {
    const out = run({});
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      gapKey: "statin-acs",
      status: "open",
      condition: { code: "394659003", display: "SPEHR Acute Coronary Syndrome 394659003" },
    });
  });

  it("a statin in the window meets it, also matched on the ingredient code; an old or cancelled one does not", () => {
    const recent = { codes: ["999", "83367"], status: "Administered", at: "2026-12-01T00:00:00Z" };
    expect(run({ orders: [recent] })[0].status).toBe("met");
    expect(run({ orders: [{ ...recent, at: "2025-01-01T00:00:00Z" }] })[0].status).toBe("open");
    expect(run({ orders: [{ ...recent, status: "REJECTED_SAFETY_ALERT" }] })[0].status).toBe(
      "open",
    );
    expect(run({ orders: [{ ...recent, status: "Cancelled" }] })[0].status).toBe("open");
    expect(run({ orders: [{ ...recent, codes: ["1191"] }] })[0].status).toBe("open");
    // an undated order counts (never silently dropped)
    expect(run({ orders: [{ ...recent, at: null }] })[0].status).toBe("met");
  });

  it("no matching condition, or a set not published yet: nothing", () => {
    expect(run({ conditions: [{ code: "44054006", display: "T2DM" }] })).toEqual([]);
    expect(run({ sets: (n) => (n === "SPEHR Statins" ? undefined : SETS[n]) })).toEqual([]);
  });

  it("encounter scope reads only the encounter pool", () => {
    const enc = rules({ ...GAP, condition_scope: "encounter" });
    expect(run({ rules: enc })).toEqual([]);
    expect(run({ rules: enc, encounterConditions: [acs] })).toHaveLength(1);
  });

  it("lists every applicable gap in rule order", () => {
    const both = rules(
      { ...GAP, rule_order: 20 },
      {
        ...GAP,
        gap_key: "hba1c-diabetes",
        condition_set: "Type 2 diabetes mellitus",
        expected_set: "SPEHR Hemoglobin A1c Tests",
        lookback_days: 90,
        rule_order: 5,
      },
    );
    const out = run({
      rules: both,
      conditions: [acs, { code: "44054006", display: "Type 2 diabetes" }],
      orders: [{ codes: ["4548-4"], status: "pending", at: "2026-12-10T00:00:00Z" }],
    });
    expect(out.map((g) => [g.gapKey, g.status, g.condition.display])).toEqual([
      ["hba1c-diabetes", "met", "Type 2 diabetes"],
      ["statin-acs", "open", "SPEHR Acute Coronary Syndrome 394659003"],
    ]);
  });

  it("helpers: order sources by vocabulary, the counting rule, order rows", () => {
    expect(orderSourcesFor("RxNorm")).toEqual(["medication_orders"]);
    expect(orderSourcesFor("LOINC")).toEqual(["lab_orders"]);
    expect(orderSourcesFor("SNOMED CT")).toEqual(["radiology_orders", "procedures"]);
    expect(orderSourcesFor("CPT")).toEqual(["procedures"]);
    expect(orderSourcesFor(null)).toHaveLength(4);
    expect(orderCountsForGap({ codes: [], status: "Completed", at: NOW }, NOW)).toBe(true);
    expect(orderCountsForGap({ codes: [], status: "discontinued", at: NOW }, NOW)).toBe(false);
    expect(
      gapOrdersOf("radiology_orders", [
        { snomed_code: "169070004", status: "Reported", ordered_at: NOW },
      ]),
    ).toEqual([{ codes: ["169070004"], status: "Reported", at: NOW }]);
    expect(
      gapOrdersOf("medication_orders", [
        { rxnorm_code: "617312", ingredient_rxcui: "83367", status: null },
      ]),
    ).toEqual([{ codes: ["617312", "83367"], status: null, at: null }]);
  });

  it("a gap becomes a chart suggestion", () => {
    const [g] = run({});
    expect(careGapSuggestion(g)).toEqual({
      suggestion_id: "care-gap:statin-acs",
      label: `Care gap: ${GAP.message}`,
      severity: "MODERATE",
      items: [
        'No order from "SPEHR Statins" in the last 365 days',
        "Diagnosis: SPEHR Acute Coronary Syndrome 394659003 (SPEHR Acute Coronary Syndrome)",
      ],
      trigger_code: "394659003",
      trigger_display: "SPEHR Acute Coronary Syndrome 394659003",
    });
  });
});

describe("loadCareGapsForMrn on a fake client", () => {
  const db = () =>
    makeFakeDb({
      value_set_uses: [gapRow(GAP)],
      patients: [{ mrn: "M1", snomed_codes: ["394659003"] }],
      conditions: [
        {
          mrn: "M1",
          snomed_code: "44054006",
          clinical_status: "active",
          category: "problem-list-item",
        },
      ],
      medication_orders: [],
      lab_orders: [],
    });
  const deps = (d: ReturnType<typeof db>) => ({
    client: d,
    loadUses: () => readValueSetUses(d),
    resolveSets: async () => sets,
    nowIso: () => NOW,
  });

  it("reads uses, conditions plus patients.snomed_codes, and only the expected set's order table", async () => {
    const d = db();
    const seen: string[] = [];
    const client = { from: (t: string) => (seen.push(t), d.from(t)) };
    const out = await loadCareGapsForMrn("M1", { ...deps(d), client });
    expect(out.map((g) => [g.gapKey, g.status])).toEqual([["statin-acs", "open"]]);
    expect(seen).toEqual(["patients", "conditions", "medication_orders"]);
  });

  it("met once the patient has a statin; nothing without rules; never throws", async () => {
    const d = db();
    d.tables.medication_orders.push({
      patient_mrn: "M1",
      rxnorm_code: "83367",
      status: "Administered",
      created_at: "2026-12-16T00:00:00Z",
    });
    expect((await loadCareGapsForMrn("M1", deps(d)))[0].status).toBe("met");
    d.tables.value_set_uses = [];
    expect(await loadCareGapsForMrn("M1", deps(d))).toEqual([]);
    const broken = { ...deps(d), loadUses: async () => Promise.reject(new Error("down")) };
    expect(await loadCareGapsForMrn("M1", broken)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  Data order sets                                                    */
/* ------------------------------------------------------------------ */

describe("data order sets", () => {
  const uses = (rows: unknown[]) => rows.map(valid) as ValueSetUseOf<"order_set_suggestion">[];

  it("definitions come from the uses (first row of an id wins), items as lines", () => {
    const defs = dataOrderSetsFrom(
      uses([ossRow(OSS), ossRow({ ...OSS, label: "Second" }, "Other set")]),
    );
    expect([...defs.keys()]).toEqual(["pulmonary-embolism"]);
    expect(defs.get("pulmonary-embolism")).toMatchObject({
      label: OSS.label,
      severity: "red",
      items: ["CT chest · STAT · SNOMED CT 169070004", "Continuous SpO2 monitoring"],
      source: "data",
    });
    expect(
      orderSetItemLine({
        kind: "med",
        code: "3443",
        display: "Diltiazem over 2 minutes",
        dose: "20 mg",
        route: "IV",
        frequency: "once",
      }),
    ).toBe("Diltiazem over 2 minutes · 20 mg · IV · once · RxNorm 3443");
  });

  it("matching: first code in the order given, by severity then id; built-in ids never come from data", () => {
    const defs = dataOrderSetsFrom(
      uses([
        ossRow(OSS),
        ossRow({ ...OSS, order_set_id: "anaphylaxis", severity: "critical" }, "SPEHR Anaphylaxis"),
      ]),
    );
    const triggers = new Map([
      ["pulmonary-embolism", new Set(["59282003", "233935004"])],
      ["anaphylaxis", new Set(["39579001"])],
      ["acs", new Set(["59282003"])],
    ]);
    expect(matchDataOrderSets(["233935004", "59282003", "39579001"], triggers, defs)).toEqual([
      { id: "anaphylaxis", triggerCode: "39579001" },
      { id: "pulmonary-embolism", triggerCode: "233935004" },
    ]);
    expect(matchDataOrderSets(["1"], triggers, defs)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  Chart text                                                         */
/* ------------------------------------------------------------------ */

describe("chart text", () => {
  const gap = (over: Partial<CareGapResult>): CareGapResult => ({
    gapKey: "statin-acs",
    message: GAP.message,
    severity: "MODERATE",
    conditionSet: GAP.condition_set,
    expectedSet: GAP.expected_set,
    lookbackDays: 365,
    condition: acs,
    status: "open",
    ...over,
  });

  it("Preventive / Screening: care gaps (open first) where any apply, else the static rows", () => {
    expect(screeningRows(null)).toEqual({ source: "static", rows: STATIC_SCREENING_ROWS });
    expect(screeningRows([])).toEqual({ source: "static", rows: STATIC_SCREENING_ROWS });
    expect(STATIC_SCREENING_ROWS.map((r) => [r.label, r.status])).toEqual([
      ["Influenza Vaccine", "Up to date"],
      ["Pneumococcal", "Due"],
      ["Tobacco Screening", "Completed"],
    ]);
    const out = screeningRows([
      gap({ gapKey: "a", message: "HbA1c done — fine", status: "met" }),
      gap({}),
    ]);
    expect(out.source).toBe("care_gaps");
    expect(out.rows.map((r) => [r.label, r.status, r.tone])).toEqual([
      ["No statin after acute coronary syndrome", "Due", "due"],
      ["HbA1c done", "Met", "ok"],
    ]);
    expect(shortGapLabel("⚠ No lactate — x")).toBe("No lactate");
  });

  it("CDS button: the suggestion's label head, or the old fixed text", () => {
    expect(cdsButtonLabel("🔴 Acute Pulmonary Embolism — PE order set suggested")).toBe(
      "🔴 Acute Pulmonary Embolism",
    );
    expect(cdsButtonLabel(null)).toBe("🔴 ACS Protocol");
    expect(cdsButtonLabel("x".repeat(50))).toHaveLength(40);
  });
});

describe("order-panel picker", () => {
  it("does not offer a LOINC set that carries a care gap as a panel", () => {
    const set = (name: string): PanelSetRow => ({
      id: name,
      name,
      status: "published",
      system: "LOINC",
      codes: [{ code: "4548-4", display: "HbA1c" }],
    });
    const library = [set("SPEHR Hemoglobin A1c Tests"), set("Some LOINC set")];
    const snap = {
      source: "table" as const,
      keys: new Set(["Care Gaps|SPEHR Hemoglobin A1c Tests|care_gap"]),
      valid: [],
      invalid: [],
    };
    expect(buildOrderPanels({ library, snap }).map((p) => p.setName)).toEqual(["Some LOINC set"]);
    expect(buildOrderPanels({ library, snap: null }).map((p) => p.setName)).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ */
/*  The CDS watcher on a fake database                                 */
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
    (h.bound[key.consumer ?? ""] ?? []).map((n) => ({ value_set_name: n, row: LIB[n] })),
  ),
  requestTerminologyUpdate: vi.fn(async () => null),
}));

const lib = (name: string, codes: string[], vocabulary: string): Row => ({
  id: `vs-${name}`,
  name,
  status: "published",
  vocabulary,
  type: "extensional",
  codes: codes.map((code) => ({ code, display: code })),
});
const LIB: Record<string, Row> = {
  "SPEHR Acute Pulmonary Embolism": lib(
    "SPEHR Acute Pulmonary Embolism",
    ["59282003"],
    "SNOMED CT",
  ),
  "SPEHR Community Acquired Pneumonia": lib(
    "SPEHR Community Acquired Pneumonia",
    ["385093006"],
    "SNOMED CT",
  ),
  "SPEHR Atrial Fibrillation": lib("SPEHR Atrial Fibrillation", ["49436004"], "SNOMED CT"),
  Anticoagulants: lib("Anticoagulants", ["1364430", "67108"], "RxNorm"),
  "SPEHR Anaphylaxis": lib("SPEHR Anaphylaxis", ["39579001"], "SNOMED CT"),
};
const PE_USE = WAVE2_STEP3_SEEDED_USES.find(
  (u) => u.value_set_name === "SPEHR Acute Pulmonary Embolism",
)!;
const AF_GAP = WAVE2_STEP3_SEEDED_USES.find((u) => u.config.gap_key === "anticoagulation-af")!;
const CAP_USE = WAVE2_PUBLISHED_USES[0];
const ADMIT = "2026-12-15T00:00:00Z";

function seedDb(useRows: unknown[], over: Record<string, Row[]> = {}) {
  h.bound = { "CDS Order Sets": ["SPEHR Community Acquired Pneumonia"] };
  h.db = makeFakeDb({
    value_set_uses: useRows.map((u) => ({ ...(u as Row), enabled: true })),
    custom_value_sets: Object.values(LIB),
    conditions: [],
    medication_orders: [],
    nlp_audit_logs: [],
    cds_suggestions: [],
    ...over,
  });
  return h.db;
}
const patient = (mrn: string, codes: string[], status = "Admitted"): Row => ({
  mrn,
  status,
  admission_time: ADMIT,
  snomed_codes: codes,
});

describe("CDS watcher: data order sets and care gaps", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    vi.resetModules();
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
  const chart = () =>
    h.db!.tables.cds_suggestions.map((r) => [r.mrn, r.suggestion_id, r.admission_key, r.dismissed]);

  it("a PE patient gets the data-defined PE order set once per admission, also on the chart", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    seedDb([PE_USE], { patients: [patient("P1", ["59282003"])] });
    await processCdsForMrn("P1");
    await processCdsForMrn("P1");
    expect(saved("P1")).toEqual([["pulmonary-embolism", "59282003"]]);
    expect(chart()).toEqual([["P1", "pulmonary-embolism", ADMIT, false]]);
    const row = h.db!.tables.cds_suggestions[0];
    expect(row.label).toBe(DATA_ORDER_SETS["pulmonary-embolism"].label);
    expect(row.items[0]).toBe(
      "CT chest (pulmonary angiogram protocol) · STAT · SNOMED CT 169070004",
    );
  });

  it("a dismissed chart suggestion is not shown again, even from another browser", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    seedDb([PE_USE], {
      patients: [patient("P2", ["59282003"])],
      cds_suggestions: [
        { mrn: "P2", suggestion_id: "pulmonary-embolism", admission_key: ADMIT, dismissed: true },
      ],
    });
    await processCdsForMrn("P2");
    expect(saved("P2")).toEqual([["pulmonary-embolism", "59282003"]]);
    expect(chart()).toEqual([["P2", "pulmonary-embolism", ADMIT, true]]);
  });

  it("an order_set_trigger row may name a data-defined order set", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    const trigger = {
      use_type: "order_set_trigger",
      consumer: "CDS Order Sets",
      value_set_name: "SPEHR Anaphylaxis",
      config: { order_set_id: "pulmonary-embolism", findings_only: false },
    };
    seedDb([PE_USE, trigger], { patients: [patient("P3", ["39579001"])] });
    await processCdsForMrn("P3");
    expect(saved("P3")).toEqual([["pulmonary-embolism", "39579001"]]);
  });

  it("built-in order sets are stored as before and now also written to the chart, once", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    seedDb([CAP_USE, PE_USE], { patients: [patient("P4", ["385093006", "59282003"])] });
    await processCdsForMrn("P4");
    expect(saved("P4")).toEqual([
      ["infection-workup", "385093006"],
      ["pulmonary-embolism", "59282003"],
    ]);
    expect(
      chart()
        .map((r) => r[1])
        .sort(),
    ).toEqual(["infection-workup", "pulmonary-embolism"]);
    // a second pass on the same admission writes nothing more
    await processCdsForMrn("P4");
    expect(
      chart()
        .map((r) => r[1])
        .sort(),
    ).toEqual(["infection-workup", "pulmonary-embolism"]);
  });

  it("no data uses: nothing new happens (CAP alone as today)", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    seedDb([CAP_USE], { patients: [patient("P5", ["385093006", "59282003"])] });
    await processCdsForMrn("P5");
    expect(saved("P5")).toEqual([["infection-workup", "385093006"]]);
    expect(chart().map((r) => r[1])).toEqual(["infection-workup"]);
  });

  it("an admitted AF patient without an anticoagulant gets the care gap once; with one, or not admitted, nothing", async () => {
    const { processCdsForMrn } = await import("@/hooks/useCdsSuggestionsWatcher");
    seedDb([AF_GAP], {
      patients: [
        patient("G1", ["49436004"]),
        patient("G2", ["49436004"]),
        patient("G3", ["49436004"], "Discharged"),
      ],
      medication_orders: [
        { patient_mrn: "G2", rxnorm_code: "1364430", status: "Administered", created_at: ADMIT },
      ],
    });
    for (const m of ["G1", "G1", "G2", "G3"]) await processCdsForMrn(m);
    expect(saved("G1")).toEqual([["care-gap:anticoagulation-af", "49436004"]]);
    expect(saved("G2")).toEqual([]);
    expect(saved("G3")).toEqual([]);
    expect(chart()).toEqual([["G1", "care-gap:anticoagulation-af", ADMIT, false]]);
    expect(h.db!.tables.cds_suggestions[0]).toMatchObject({
      severity: "MODERATE",
      trigger_code: "49436004",
    });
  });
});
