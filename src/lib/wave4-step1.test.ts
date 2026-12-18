/**
 * Wave 4, step 1 (docs/use-catalogue/wave4.md on claude/wave4-catalogue): quality and population-health uses on
 * existing kinds; nothing that changes an invoice, a charge line, a billing code or a total.
 *   - catalogue orders SPEHR Systemic Antibiotics (sepsis and CAP gaps) and SPEHR Blood Culture Procedures (CPT 87040,
 *     sepsis gap), and the seeded diabetes statin gap and registry tiles;
 *   - ICD-10-CM / CPT catalogue plumbing: lookup modes, vocabulary detection, CPT code terms, the naming guard;
 *   - the gaps on a patient (a CPT expected set reads procedures);
 *   - registry tiles: order, hidden until published, conditions plus patients.snomed_codes;
 *   - FHIR Condition.category from conditions.category.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: () => undefined, from: () => ({}) },
}));

import {
  careGapEntriesOf,
  careGapRules,
  readUseSpec,
  resetUseWarnings,
  validateValueSetUse,
  type UseSpec,
  type ValueSetUseOf,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  ANTIBIOTICS,
  BLOOD_CULTURES,
  CARE_GAPS,
  STATINS,
  USE_CATALOGUE,
  WAVE2_PUBLISHED_USES,
  WAVE2_STEP3_SEEDED_USES,
  WAVE3_SEEDED_USES,
  WAVE4_SEEDED_USES,
  type CatalogueOrder,
} from "../../supabase/functions/_shared/use-catalogue";
import {
  CATALOGUE_WIP_CAP,
  catalogueDependencyRow,
  catalogueVocabularyProblem,
  lookupModeOf,
  planCatalogueOrders,
} from "../../supabase/functions/_shared/catalogue-orders";
import {
  SEARCH_PLAN_REGISTRY,
  chooseVocabulary,
  isCptCodeTerm,
  normText,
  planSearch,
  type ContentRequirement,
} from "../../supabase/functions/_shared/requirement-content";
import {
  authorRequirementContent,
  type ContentPort,
  type LiveCounts,
} from "../../supabase/functions/_shared/requirement-content-io";
import {
  contentRequirementOf,
  vocabularyHint,
} from "../../supabase/functions/_shared/requirement-packets";
import { conditionCategoryFor } from "../../supabase/functions/_shared/fhir-condition-category";
import {
  evaluateCareGaps,
  gapOrdersOf,
  orderSourcesFor,
  type CareGapSet,
  type GapOrder,
} from "./care-gaps";
import {
  DEFAULT_COHORT_TILE_USES,
  cohortTilesFromUses,
  loadAdmittedCohort,
  loadPublishedSetNames,
  visibleCohortTiles,
} from "@/hooks/useCohortCounts";
import { makeFakeDb } from "./test-support/fake-supabase";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");
afterEach(() => resetUseWarnings());

const WAVE4 = USE_CATALOGUE.filter((o) => o.wave === 4);
const SEPSIS = "Sepsis Indicators";
const CAP = "SPEHR Community Acquired Pneumonia";
const T2DM = "Type 2 diabetes mellitus";
/** Published on 2026-12-18 (read-only SELECT), the ones these uses name. */
const PUBLISHED = [
  SEPSIS,
  CAP,
  T2DM,
  "COPD",
  "SPEHR Ischemic Stroke",
  "SPEHR Atrial Fibrillation",
  "High Acuity ED Presentations",
];
const BILLING_CONSUMER = /invoice|charge|billing|claim|coding|risk.?adjust/i;

/* ------------------------------------------------------------------ */
/*  Catalogue orders                                                   */
/* ------------------------------------------------------------------ */

describe("wave 4 catalogue orders", () => {
  it("are the antibiotic and blood-culture care-gap sets, ranked after every earlier order, each with a valid use", () => {
    expect(WAVE4.map((o) => [o.rank, o.name, o.use.use_type, o.vocabulary])).toEqual([
      [41, ANTIBIOTICS, "care_gap", "RxNorm"],
      [42, BLOOD_CULTURES, "care_gap", "CPT"],
    ]);
    const earlier = USE_CATALOGUE.filter((o) => o.wave < 4);
    expect(Math.min(...WAVE4.map((o) => o.rank))).toBeGreaterThan(
      Math.max(...earlier.map((o) => o.rank)),
    );
    for (const o of WAVE4) {
      const { spec, reason } = readUseSpec({ use: o.use });
      expect(reason, o.name).toBeNull();
      expect(spec).toEqual(o.use);
      expect(o.use.value_set_name).toBe(o.name);
      expect(o.use.consumer).toBe(CARE_GAPS);
      expect(o.consumer_file).toBe("src/lib/care-gaps.ts");
    }
    const names = USE_CATALOGUE.map((o) => normText(o.name));
    expect(new Set(names).size).toBe(names.length);
  });

  it("carry the sepsis and CAP antibiotic gaps and the sepsis blood-culture gap, on this encounter's diagnoses", () => {
    const gaps = WAVE4.flatMap((o) =>
      careGapEntriesOf(o.use.config as never).map((g) => ({ owner: o.name, ...g })),
    );
    expect(
      gaps.map((g) => [g.gap_key, g.condition_set, g.expected_set, g.severity, g.lookback_days]),
    ).toEqual([
      ["antibiotic-sepsis", SEPSIS, ANTIBIOTICS, "HIGH", 14],
      ["antibiotic-cap", CAP, ANTIBIOTICS, "HIGH", 14],
      ["blood-culture-sepsis", SEPSIS, BLOOD_CULTURES, "HIGH", 7],
    ]);
    for (const g of gaps) {
      expect(g.condition_scope).toBe("encounter");
      expect(g.expected_set).toBe(g.owner);
      expect(PUBLISHED).toContain(g.condition_set);
    }
  });

  it("are placed as a drug lookup and a CPT lookup, with their search plans", () => {
    const [abx, bc] = WAVE4;
    expect(catalogueDependencyRow(abx, "d").lookup_mode).toBe("drug");
    expect(catalogueDependencyRow(bc, "d")).toMatchObject({
      lookup_mode: "cpt",
      consumer: CARE_GAPS,
      value_set_name: BLOOD_CULTURES,
      value_set_id: null,
    });
    for (const o of WAVE4) expect(SEARCH_PLAN_REGISTRY[normText(o.name)]).toEqual(o.search);
    // the drug lists: ingredients, under the authoring's 40-substance cap, holding the live antibacterials
    expect(abx.search.terms.length).toBeLessThanOrEqual(40);
    expect(abx.search.terms).toEqual(
      expect.arrayContaining([
        "Amoxicillin",
        "Ampicillin",
        "Piperacillin",
        "Ceftriaxone",
        "Azithromycin",
        "Metronidazole",
        "Vancomycin",
      ]),
    );
    expect(bc.search).toEqual({ shape: "members", terms: ["87040"] });
    expect(planSearch(contentRequirementOf(catalogueDependencyRow(bc, "d")))).toMatchObject({
      vocabulary: "CPT",
      kind: "procedure",
      searchVocabulary: "CPT",
      shape: "members",
      source: "registry",
    });
  });

  it("go behind every earlier order under the unchanged cap", () => {
    expect(CATALOGUE_WIP_CAP).toBe(10);
    const earlier = new Set(USE_CATALOGUE.filter((o) => o.wave < 4).map((o) => o.name));
    const first = planCatalogueOrders({ deps: [], packets: [], publishedNames: new Set() });
    expect(first.actions.some((a) => a.order.wave === 4)).toBe(false);
    const next = planCatalogueOrders({ deps: [], packets: [], publishedNames: earlier });
    expect(next.actions.map((a) => a.order.name)).toEqual([ANTIBIOTICS, BLOOD_CULTURES]);
  });
});

/* ------------------------------------------------------------------ */
/*  ICD-10-CM and CPT plumbing                                         */
/* ------------------------------------------------------------------ */

const fixture = (over: Partial<CatalogueOrder>): CatalogueOrder => ({
  name: "SPEHR CT Head Medical Necessity Diagnoses ICD-10",
  wave: 9,
  rank: 99,
  vocabulary: "ICD-10-CM",
  consumer_label: "Test consumer",
  consumer_file: "src/lib/test.ts",
  purpose: "Test: a set the test consumer reads",
  use: {
    use_type: "chart_chip",
    consumer: "Test Consumer",
    value_set_name: over.name ?? "SPEHR CT Head Medical Necessity Diagnoses ICD-10",
    config: { label: "T", title: "Test", order: 1 },
  },
  search: { shape: "one_root", terms: ["Cerebrovascular disease"] },
  ...over,
});
const req = (over: Partial<ContentRequirement>): ContentRequirement => ({
  name: "X",
  consumer: "C",
  purpose: null,
  lookup_mode: "by_name",
  vocabulary_hint: null,
  required: false,
  ...over,
});

describe("ICD-10-CM and CPT catalogue orders", () => {
  it("lookup modes: drug, lab, icd10, cpt, else by name", () => {
    expect(lookupModeOf({ vocabulary: "RxNorm" })).toBe("drug");
    expect(lookupModeOf({ vocabulary: "LOINC" })).toBe("lab");
    expect(lookupModeOf({ vocabulary: "ICD-10-CM" })).toBe("icd10");
    expect(lookupModeOf({ vocabulary: "CPT" })).toBe("cpt");
    expect(lookupModeOf({ vocabulary: "SNOMED CT" })).toBe("by_name");
  });

  it("the content author reads the vocabulary from the new modes, whatever the name says", () => {
    expect(chooseVocabulary(req({ name: "SPEHR CT Head Diagnoses", lookup_mode: "icd10" }))).toBe(
      "ICD-10-CM",
    );
    expect(chooseVocabulary(req({ name: "Sepsis", lookup_mode: "cpt" }))).toBe("CPT");
    expect(vocabularyHint({ value_set_name: "X", lookup_mode: "icd10" })).toBe("ICD-10-CM");
    expect(vocabularyHint({ value_set_name: "X", lookup_mode: "cpt" })).toBe("CPT");
    // unchanged: by name, "CT" still reads as CPT and "ICD-10" as ICD-10-CM; RxNorm / LOINC by mode
    expect(
      chooseVocabulary(req({ name: "CT Abdomen and Pelvis", purpose: "imaging charge" })),
    ).toBe("CPT");
    expect(
      chooseVocabulary(req({ name: "SPEHR CT Head Medical Necessity Diagnoses ICD-10" })),
    ).toBe("ICD-10-CM");
    expect(chooseVocabulary(req({ name: "Statins", lookup_mode: "drug" }))).toBe("RxNorm");
    expect(chooseVocabulary(req({ name: "Panel", lookup_mode: "lab" }))).toBe("LOINC");
    // "SNOMED CT" names a code system, not a CT scan
    expect(
      chooseVocabulary(
        req({ name: "SPEHR Fall Risk Conditions", purpose: "SNOMED CT conditions" }),
      ),
    ).toBe("SNOMED CT");
    expect(chooseVocabulary(req({ name: "Isolation Precaution Diagnoses" }))).toBe("SNOMED CT");
  });

  it("every catalogue order reads as its own vocabulary (with its mode, and by name for ICD-10-CM / CPT)", () => {
    for (const o of USE_CATALOGUE) {
      expect(catalogueVocabularyProblem(o), o.name).toBeNull();
      expect(chooseVocabulary(contentRequirementOf(catalogueDependencyRow(o, "d"))), o.name).toBe(
        o.vocabulary,
      );
    }
  });

  it("an ICD-10-CM order must say ICD-10 in its name; a CPT or SNOMED CT name must not mis-read", () => {
    expect(catalogueVocabularyProblem(fixture({}))).toBeNull();
    expect(
      catalogueVocabularyProblem(fixture({ name: "SPEHR CT Head Medical Necessity Diagnoses" })),
    ).toMatch(/must say "ICD-10" in its name/);
    expect(
      catalogueVocabularyProblem(fixture({ name: "SPEHR Blood Cultures", vocabulary: "CPT" })),
    ).toMatch(/by name alone the vocabulary would be read as SNOMED CT, not CPT/);
    expect(
      catalogueVocabularyProblem(
        fixture({ name: "SPEHR Blood Culture CPT Codes", vocabulary: "CPT" }),
      ),
    ).toBeNull();
    expect(
      catalogueVocabularyProblem(fixture({ name: "SPEHR CT Findings", vocabulary: "SNOMED CT" })),
    ).toMatch(/would be read as CPT, not SNOMED CT/);
    // the ICD-10 fixture is placed with mode icd10 and authored in ICD-10-CM
    const dep = catalogueDependencyRow(fixture({}), "d");
    expect(dep.lookup_mode).toBe("icd10");
    expect(planSearch(contentRequirementOf(dep))).toMatchObject({
      vocabulary: "ICD-10-CM",
      searchVocabulary: "SNOMED CT",
      rootKind: "condition",
    });
  });

  it("the planner skips an order whose vocabulary would be mis-read, and places the rest", () => {
    const bad = fixture({ name: "SPEHR CT Head Medical Necessity Diagnoses" });
    const good = fixture({ rank: 100 });
    const plan = planCatalogueOrders({
      deps: [],
      packets: [],
      publishedNames: new Set(),
      catalogue: [bad, good],
    });
    expect(plan.actions.map((a) => a.order.name)).toEqual([good.name]);
    expect(plan.skipped).toEqual([
      { name: bad.name, reason: 'an ICD-10-CM order must say "ICD-10" in its name' },
    ]);
  });

  it("no ICD-10-CM order is placed, and no wave 4 order or seed drives billing", () => {
    expect(USE_CATALOGUE.some((o) => o.vocabulary === "ICD-10-CM")).toBe(false);
    for (const u of [...WAVE4.map((o) => o.use), ...WAVE4_SEEDED_USES]) {
      expect(["care_gap", "cohort_tile"]).toContain(u.use_type);
      expect(u.consumer).not.toMatch(BILLING_CONSUMER);
    }
  });
});

/* ------------------------------------------------------------------ */
/*  CPT code terms in the content author                               */
/* ------------------------------------------------------------------ */

function fakePort(over: Partial<ContentPort> & { live?: LiveCounts } = {}): ContentPort {
  return {
    search: async () => {
      throw new Error("a CPT code term is not word-searched");
    },
    isA: async () => true,
    expand: async () => {
      throw new Error("CPT has no hierarchy here");
    },
    crosswalk: async () => [],
    rxProperties: async () => "unknown",
    rxRelated: async () => [],
    verify: async (_v, code) => ({ outcome: "active", display: `CPT ${code}` }),
    version: async () => "UMLS 2026AB",
    liveCounts: async (columns) =>
      Object.fromEntries(columns.map((c) => [c, over.live?.[c] ?? {}])) as LiveCounts,
    ...over,
  };
}

describe("authoring the blood-culture set", () => {
  const bc = USE_CATALOGUE.find((o) => o.name === BLOOD_CULTURES)!;
  const r = contentRequirementOf(catalogueDependencyRow(bc, "d1"));

  it("a CPT code term is a five-character code (Category II/III end in F/T)", () => {
    expect(isCptCodeTerm("87040")).toBe(true);
    expect(isCptCodeTerm(" 3044F ")).toBe(true);
    expect(isCptCodeTerm("0042T")).toBe(true);
    expect(isCptCodeTerm("8704")).toBe(false);
    expect(isCptCodeTerm("Blood culture")).toBe(false);
    expect(isCptCodeTerm("2524-7")).toBe(false);
  });

  it("87040 is looked up as that exact CPT code (checked once) and counted in procedures", async () => {
    const verified: string[] = [];
    const port = fakePort({
      verify: async (vocab, code) => {
        verified.push(`${vocab} ${code}`);
        return { outcome: "active", display: "Culture, bacterial; blood, aerobic" };
      },
      live: { "procedures.cpt_code": { "87040": 47 } },
    });
    const out = await authorRequirementContent(r, port, { nowIso: () => "2026-12-18T00:00:00Z" });
    expect(out.kind).toBe("content");
    if (out.kind !== "content") return;
    expect(out.content).toMatchObject({
      status: "authored",
      vocabulary: "CPT",
      kind: "procedure",
      definition: "extensional",
    });
    expect(out.content.codes.map((c) => c.code)).toEqual(["87040"]);
    expect(out.content.live.by_table).toEqual({ "procedures.cpt_code": 47 });
    expect(verified).toEqual(["CPT 87040"]);
  });

  it("an inactive code holds the set; a lookup failure retries", async () => {
    const held = await authorRequirementContent(
      r,
      fakePort({ verify: async () => ({ outcome: "invalid", reason: "not found" }) }),
      { nowIso: () => "2026-12-18T00:00:00Z" },
    );
    expect(held.kind === "content" && held.content.status).toBe("held");
    const retry = await authorRequirementContent(
      r,
      fakePort({ verify: async () => ({ outcome: "inconclusive", error: "429" }) }),
      { nowIso: () => "2026-12-18T00:00:00Z" },
    );
    expect(retry.kind).toBe("retry");
  });
});

/* ------------------------------------------------------------------ */
/*  Seed                                                               */
/* ------------------------------------------------------------------ */

describe("seed 20261218130000_wave4_care_gaps_cohort_tiles_seed.sql", () => {
  const sql = read(
    "../../supabase/migrations/20261218130000_wave4_care_gaps_cohort_tiles_seed.sql",
  );
  const json = JSON.parse(sql.slice(sql.indexOf("$uses$") + 6, sql.lastIndexOf("$uses$")));

  it("holds exactly WAVE4_SEEDED_USES, each a valid row", () => {
    expect(json).toEqual(WAVE4_SEEDED_USES.map((u) => ({ ...u })));
    for (const u of WAVE4_SEEDED_USES) {
      const v = validateValueSetUse({ ...u, enabled: true });
      expect(v.ok, u.value_set_name).toBe(true);
    }
    expect(WAVE4_SEEDED_USES.map((u) => [u.use_type, u.value_set_name])).toEqual([
      ["care_gap", T2DM],
      ["cohort_tile", "COPD"],
      ["cohort_tile", T2DM],
      ["cohort_tile", "SPEHR Ischemic Stroke"],
      ["cohort_tile", "SPEHR Atrial Fibrillation"],
      ["cohort_tile", "SPEHR Heart Failure"],
      ["cohort_tile", "SPEHR Malignant Neoplastic Disease"],
    ]);
  });

  it("only inserts uses, never overwriting one", () => {
    expect(sql).toMatch(/ON CONFLICT \(consumer, value_set_name, use_type\) DO NOTHING;/);
    expect(sql).not.toMatch(
      /\bUPDATE public\.|DELETE FROM|INSERT INTO public\.value_set_dependencies|fhir_invoices|fhir_charge_items/,
    );
  });

  it("the tiles reuse sets that exist (published or ordered), and none is ordered again", () => {
    const ordered = new Set(USE_CATALOGUE.map((o) => o.name));
    for (const u of WAVE4_SEEDED_USES)
      expect(PUBLISHED.includes(u.value_set_name) || ordered.has(u.value_set_name)).toBe(true);
    expect(ordered.has("SPEHR Heart Failure")).toBe(true);
    expect(ordered.has("SPEHR Malignant Neoplastic Disease")).toBe(true);
    expect(USE_CATALOGUE.filter((o) => o.wave === 4).map((o) => o.name)).not.toContain("COPD");
  });

  it("no row key, gap key or gap is carried twice (every catalogue order, bind and seed)", () => {
    const key = (u: UseSpec) => `${u.consumer}|${u.value_set_name}|${u.use_type}`;
    const all: UseSpec[] = [
      ...USE_CATALOGUE.map((o) => o.use),
      ...WAVE2_PUBLISHED_USES,
      ...WAVE2_STEP3_SEEDED_USES,
      ...WAVE3_SEEDED_USES,
      ...WAVE4_SEEDED_USES,
    ];
    expect(new Set(all.map(key)).size).toBe(all.length);
    const gaps = all
      .filter((u) => u.use_type === "care_gap")
      .flatMap((u) => careGapEntriesOf(u.config as never));
    const gapKeys = gaps.map((g) => g.gap_key);
    expect(new Set(gapKeys).size).toBe(gapKeys.length);
    const pairs = gaps.map((g) => `${g.condition_set}|${g.expected_set}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    const tileKeys = all
      .filter((u) => u.use_type === "cohort_tile")
      .map((u) => String(u.config.tile_key));
    expect(new Set(tileKeys).size).toBe(tileKeys.length);
  });
});

/* ------------------------------------------------------------------ */
/*  The gaps on a patient                                              */
/* ------------------------------------------------------------------ */

describe("wave 4 gaps on a patient", () => {
  const set = (name: string, codes: string[], vocabulary = "SNOMED CT"): CareGapSet => ({
    name,
    vocabulary,
    codes: codes.map((code) => ({ code, display: `${name} ${code}` })),
  });
  const SETS: Record<string, CareGapSet> = {
    [SEPSIS]: set(SEPSIS, ["91302008"]),
    [CAP]: set(CAP, ["385093006"]),
    [T2DM]: set(T2DM, ["44054006"]),
    [ANTIBIOTICS]: set(ANTIBIOTICS, ["2193", "18631", "74169"], "RxNorm"),
    [BLOOD_CULTURES]: set(BLOOD_CULTURES, ["87040"], "CPT"),
    [STATINS]: set(STATINS, ["83367"], "RxNorm"),
  };
  const uses = [...WAVE4.map((o) => o.use), ...WAVE4_SEEDED_USES]
    .filter((u) => u.use_type === "care_gap")
    .map((u) => {
      const v = validateValueSetUse({ ...u, enabled: true });
      if (!v.ok) throw new Error(v.reason);
      return v.use as ValueSetUseOf<"care_gap">;
    });
  const rules = careGapRules(uses);
  const NOW = "2026-12-18T12:00:00Z";
  const med = (code: string, at = "2026-12-17T00:00:00Z"): GapOrder => ({
    codes: [code],
    status: "active",
    at,
  });
  const gaps = (
    encounter: string[],
    orders: GapOrder[] = [],
    opts: { active?: string[]; sets?: Record<string, CareGapSet> } = {},
  ) =>
    evaluateCareGaps({
      rules,
      sets: (n) => (opts.sets ?? SETS)[n],
      conditions: [...encounter, ...(opts.active ?? [])].map((code) => ({ code, display: "" })),
      encounterConditions: encounter.map((code) => ({ code, display: "" })),
      orders,
      nowIso: NOW,
    }).map((g) => [g.gapKey, g.status]);

  it("a CPT expected set is read from procedures (by the set's vocabulary, not its name)", () => {
    expect(orderSourcesFor(SETS[BLOOD_CULTURES].vocabulary)).toEqual(["procedures"]);
    expect(orderSourcesFor("RxNorm")).toEqual(["medication_orders"]);
    expect(
      gapOrdersOf("procedures", [
        { cpt_code: "87040", snomed_code: null, status: "completed", performed_at: NOW },
      ]),
    ).toEqual([{ codes: ["87040"], status: "completed", at: NOW }]);
  });

  it("sepsis: blood cultures then antibiotics, in rule order; a culture and ceftriaxone meet both", () => {
    expect(gaps(["91302008"])).toEqual([
      ["blood-culture-sepsis", "open"],
      ["antibiotic-sepsis", "open"],
    ]);
    const culture = gapOrdersOf("procedures", [
      { cpt_code: "87040", status: "completed", performed_at: "2026-12-18T01:00:00Z" },
    ]);
    expect(gaps(["91302008"], [...culture, med("2193")])).toEqual([
      ["blood-culture-sepsis", "met"],
      ["antibiotic-sepsis", "met"],
    ]);
    // outside the window, or cancelled: the gap stays open
    expect(gaps(["91302008"], [med("2193", "2026-11-01T00:00:00Z")])).toContainEqual([
      "antibiotic-sepsis",
      "open",
    ]);
    expect(gaps(["91302008"], [{ ...med("2193"), status: "cancelled" }])).toContainEqual([
      "antibiotic-sepsis",
      "open",
    ]);
  });

  it("pneumonia: the antibiotic gap (carried by the antibiotics row); sepsis only on the problem list does not count", () => {
    expect(gaps(["385093006"])).toEqual([["antibiotic-cap", "open"]]);
    expect(gaps(["385093006"], [med("74169")])).toEqual([["antibiotic-cap", "met"]]);
    expect(gaps([], [], { active: ["91302008", "385093006"] })).toEqual([]);
  });

  it("type 2 diabetes: the statin gap, on any active diagnosis", () => {
    expect(gaps([], [], { active: ["44054006"] })).toEqual([["statin-diabetes", "open"]]);
    expect(gaps([], [med("83367")], { active: ["44054006"] })).toEqual([
      ["statin-diabetes", "met"],
    ]);
  });

  it("silent until both sets of a gap are published", () => {
    const { [ANTIBIOTICS]: _a, [STATINS]: _s, ...partial } = SETS;
    void _a;
    void _s;
    expect(gaps(["91302008", "385093006"], [], { active: ["44054006"], sets: partial })).toEqual([
      ["blood-culture-sepsis", "open"],
    ]);
  });
});

/* ------------------------------------------------------------------ */
/*  Registry tiles                                                     */
/* ------------------------------------------------------------------ */

describe("registry tiles", () => {
  const hrrp = USE_CATALOGUE.find((o) => o.use.use_type === "cohort_tile")!;
  const asRow = (u: UseSpec) => ({ ...(u as ValueSetUseOf<"cohort_tile">), enabled: true });
  const tiles = cohortTilesFromUses([
    ...DEFAULT_COHORT_TILE_USES,
    asRow(hrrp.use),
    ...WAVE4_SEEDED_USES.filter((u) => u.use_type === "cohort_tile").map(asRow),
  ]);

  it("follow High-Acuity and Readmission Risk on the existing strip", () => {
    expect(tiles.map((t) => [t.key, t.label, t.valueSetName])).toEqual([
      ["high-acuity", "High-Acuity", "High Acuity ED Presentations"],
      ["readmission-risk", "Readmission Risk", hrrp.name],
      ["copd-registry", "COPD", "COPD"],
      ["diabetes-registry", "Diabetes", T2DM],
      ["stroke-cohort", "Stroke", "SPEHR Ischemic Stroke"],
      ["af-registry", "AF", "SPEHR Atrial Fibrillation"],
      ["hf-registry", "Heart Failure", "SPEHR Heart Failure"],
      ["cancer-registry", "Oncology", "SPEHR Malignant Neoplastic Disease"],
    ]);
  });

  it("a tile is hidden until its set is published; when the names cannot be read every tile shows", () => {
    expect(visibleCohortTiles(tiles, new Set(PUBLISHED)).map((t) => t.key)).toEqual([
      "high-acuity",
      "copd-registry",
      "diabetes-registry",
      "stroke-cohort",
      "af-registry",
    ]);
    expect(visibleCohortTiles(tiles, null)).toEqual(tiles);
    // the built-in tile alone, its set published: unchanged
    const builtIn = cohortTilesFromUses(DEFAULT_COHORT_TILE_USES);
    expect(visibleCohortTiles(builtIn, new Set(PUBLISHED))).toEqual(builtIn);
  });

  it("reads the published names once; a failed read is null and never throws", async () => {
    const db = makeFakeDb({
      custom_value_sets: [
        { name: "COPD", status: "published" },
        { name: "SPEHR Heart Failure", status: "draft" },
      ],
    });
    expect(await loadPublishedSetNames(db)).toEqual(new Set(["COPD"]));
    const failing = {
      from: () => ({
        select: () => ({ eq: async () => ({ data: null, error: { message: "boom" } }) }),
      }),
    };
    expect(await loadPublishedSetNames(failing)).toBeNull();
    const throwing = {
      from: () => {
        throw new Error("offline");
      },
    };
    expect(await loadPublishedSetNames(throwing)).toBeNull();
  });

  it("a registry tile counts admitted patients by an active condition or a code on patients.snomed_codes", async () => {
    const db = makeFakeDb({
      patients: [
        { mrn: "A", last_name: "Adams", status: "Admitted", snomed_codes: ["44054006"] },
        { mrn: "B", last_name: "Baker", status: "Admitted", snomed_codes: [] },
        { mrn: "C", last_name: "Clark", status: "Admitted", snomed_codes: null },
        { mrn: "D", last_name: "Dent", status: "Discharged", snomed_codes: ["44054006"] },
      ],
      conditions: [
        { mrn: "B", snomed_code: "44054006", clinical_status: "active" },
        { mrn: "C", snomed_code: "44054006", clinical_status: "resolved" },
      ],
    });
    const out = await loadAdmittedCohort(T2DM, undefined, db, async () => ["44054006"]);
    expect(out?.map((p) => p.mrn)).toEqual(["A", "B"]);
  });
});

/* ------------------------------------------------------------------ */
/*  FHIR Condition.category                                            */
/* ------------------------------------------------------------------ */

describe("FHIR Condition.category from conditions.category", () => {
  const code = (c: unknown) => conditionCategoryFor(c)[0].coding[0].code;

  it("problem-list items (and past history) are Problem List Items; the rest stay encounter diagnoses", () => {
    expect(code("problem-list-item")).toBe("problem-list-item");
    expect(code("medical-history")).toBe("problem-list-item");
    expect(code(" Problem-List-Item ")).toBe("problem-list-item");
    expect(code("encounter-diagnosis")).toBe("encounter-diagnosis");
    expect(code(null)).toBe("encounter-diagnosis");
    expect(code(undefined)).toBe("encounter-diagnosis");
    expect(code("something-else")).toBe("encounter-diagnosis");
  });

  it("is the base condition-category coding, as the poll sent before for an encounter diagnosis", () => {
    expect(conditionCategoryFor("encounter-diagnosis")).toEqual([
      {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/condition-category",
            code: "encounter-diagnosis",
            display: "Encounter Diagnosis",
          },
        ],
      },
    ]);
    expect(conditionCategoryFor("problem-list-item")[0].coding[0]).toEqual({
      system: "http://terminology.hl7.org/CodeSystem/condition-category",
      code: "problem-list-item",
      display: "Problem List Item",
    });
  });

  it("the poll selects the column and builds the category from it", () => {
    const src = read("../../supabase/functions/fhir-outbound-poll/index.ts");
    expect(src).toMatch(/category: conditionCategoryFor\(c\.category\)/);
    expect(src).toMatch(/icd10_display, category, verification_status/);
    expect(src).not.toMatch(/code: "encounter-diagnosis"/);
  });
});
