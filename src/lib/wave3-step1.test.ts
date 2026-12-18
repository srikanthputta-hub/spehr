/**
 * Wave 3, step 1 (docs/use-catalogue/wave3.md on claude/wave3-catalogue): operations uses on existing kinds.
 *   - care_gap rows may carry several gaps (`gaps`): TS validation, rules, the board text, and the migration's SQL
 *     (kept in step with the TS and with the live baseline 20261217100000);
 *   - the wave 3 catalogue orders (HRRP cohort tile, VTE risk conditions, four drug sets) and the seeded gaps;
 *   - the gaps on a patient: ACS, heart failure, stroke, COPD, VTE risk;
 *   - operations readers match patients.snomed_codes too (banner, bed-board badge, cohort tiles);
 *   - the Discharge Conformance dependency rows.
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
  describeUseSpec,
  readUseSpec,
  resetUseWarnings,
  validateValueSetUse,
  type ValueSetUseOf,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  ANTICOAGULANTS,
  ANTIPLATELETS,
  BETA_BLOCKERS,
  CARE_GAPS,
  HRRP,
  MRA,
  P2Y12,
  USE_CATALOGUE,
  VTE_RISK,
  WAVE2_PUBLISHED_USES,
  WAVE2_STEP3_SEEDED_USES,
  WAVE3_SEEDED_USES,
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
import { evaluateCareGaps, type CareGapSet, type GapOrder } from "./care-gaps";
import {
  consultHitsFor,
  diagnosisCodesByMrn,
  isolationHitsFor,
  latestPatientRowByMrn,
  loadDiagnosisCodesForMrn,
  patientSnomedCodes,
  precautionsByMrn,
  unionDiagnosisCodes,
} from "./patient-codes";
import { patientSnomedCodes as watcherPatientSnomedCodes } from "@/hooks/useCdsSuggestionsWatcher";
import {
  DEFAULT_COHORT_TILE_USES,
  cohortTilesFromUses,
  loadAdmittedCohort,
} from "@/hooks/useCohortCounts";
import { makeFakeDb } from "./test-support/fake-supabase";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");
afterEach(() => resetUseWarnings());

const GAP = {
  gap_key: "beta-blocker-hf",
  message: "Heart failure without a beta blocker — start one",
  severity: "MODERATE",
  condition_set: "SPEHR Heart Failure",
  expected_set: "SPEHR Beta Blockers",
  lookback_days: 365,
  rule_order: 71,
};
const EXTRA = {
  ...GAP,
  gap_key: "beta-blocker-acs",
  message: "No beta blocker after ACS — start one",
  condition_set: "SPEHR Acute Coronary Syndrome",
  rule_order: 14,
};
const row = (config: Record<string, unknown>, name = "SPEHR Beta Blockers") => ({
  consumer: CARE_GAPS,
  value_set_name: name,
  use_type: "care_gap",
  config,
  enabled: true,
});
const reason = (config: Record<string, unknown>, name?: string) => {
  const v = validateValueSetUse(row(config, name));
  return v.ok ? null : v.reason;
};

/* ------------------------------------------------------------------ */
/*  Several gaps on one row                                            */
/* ------------------------------------------------------------------ */

describe("care_gap: one row, several gaps", () => {
  it("a single-gap row is unchanged; a row with extra gaps is valid when every gap names the row's set", () => {
    expect(reason(GAP)).toBeNull();
    expect(reason({ ...GAP, gaps: [EXTRA] })).toBeNull();
    expect(reason({ ...GAP, gaps: [{ ...EXTRA, condition_scope: "encounter" }] })).toBeNull();
  });

  it("rejects malformed extra gaps", () => {
    expect(reason({ ...GAP, gaps: [] })).toMatch(/gaps must be a list of 1-10/);
    expect(reason({ ...GAP, gaps: "x" })).toMatch(/gaps must be a list/);
    expect(
      reason({
        ...GAP,
        gaps: Array.from({ length: 11 }, (_, i) => ({ ...EXTRA, gap_key: `g${i}` })),
      }),
    ).toMatch(/1-10/);
    expect(reason({ ...GAP, gaps: [1] })).toMatch(/gaps\[0\] must be an object/);
    expect(reason({ ...GAP, gaps: [{ ...EXTRA, gaps: [] }] })).toMatch(/cannot carry gaps/);
    expect(reason({ ...GAP, gaps: [{ ...EXTRA, severity: "LOW" }] })).toMatch(
      /care_gap\.gaps\[0\]\.severity/,
    );
    expect(reason({ ...GAP, gaps: [{ ...EXTRA, lookback_days: 0 }] })).toMatch(/lookback_days/);
    expect(reason({ ...GAP, gaps: [{ ...EXTRA, gap_key: GAP.gap_key }] })).toMatch(/repeats/);
    expect(
      reason({ ...GAP, gaps: [EXTRA, { ...EXTRA, condition_set: "SPEHR Ischemic Stroke" }] }),
    ).toMatch(/repeats "beta-blocker-acs"/);
    // ownership: every gap names the row's set
    expect(reason({ ...GAP, gaps: [{ ...EXTRA, expected_set: "SPEHR Statins" }] })).toMatch(
      /gaps\[0\] must name the row's set/,
    );
    // the top-level gap keeps its old messages
    expect(reason({ ...GAP, gap_key: "Bad Key" })).toBe(
      "care_gap.gap_key must be a lowercase slug",
    );
  });

  it("each gap is its own rule, all rows' gaps in rule order, one per gap key", () => {
    const uses = [
      validateValueSetUse(row({ ...GAP, gaps: [EXTRA] })),
      validateValueSetUse(
        row(
          {
            ...GAP,
            gap_key: "statin-acs",
            expected_set: "SPEHR Statins",
            condition_set: "SPEHR Acute Coronary Syndrome",
            rule_order: 10,
            // a duplicate key in another row loses to the earlier rule order
            gaps: [{ ...EXTRA, expected_set: "SPEHR Statins", rule_order: 99 }],
          },
          "SPEHR Statins",
        ),
      ),
    ].map((v) => (v.ok ? v.use : null)) as ValueSetUseOf<"care_gap">[];
    expect(uses.every(Boolean)).toBe(true);
    const rules = careGapRules(uses);
    expect(rules.map((r) => [r.gapKey, r.expectedSet])).toEqual([
      ["statin-acs", "SPEHR Statins"],
      ["beta-blocker-acs", "SPEHR Beta Blockers"],
      ["beta-blocker-hf", "SPEHR Beta Blockers"],
    ]);
    expect(careGapEntriesOf(uses[0].config).map((g) => g.gap_key)).toEqual([
      "beta-blocker-hf",
      "beta-blocker-acs",
    ]);
    expect("gaps" in careGapEntriesOf(uses[0].config)[0]).toBe(false);
  });

  it("the To author row says what every gap will drive", () => {
    const one = readUseSpec({ use: row(GAP) }).spec!;
    expect(describeUseSpec(one)).toBe(
      "MODERATE care gap (beta-blocker-hf: SPEHR Heart Failure without SPEHR Beta Blockers in 365 d)",
    );
    const two = readUseSpec({ use: row({ ...GAP, gaps: [EXTRA] }) }).spec!;
    expect(describeUseSpec(two)).toBe(
      "MODERATE care gap (beta-blocker-hf: SPEHR Heart Failure without SPEHR Beta Blockers in 365 d) + 1 more (beta-blocker-acs: SPEHR Acute Coronary Syndrome without SPEHR Beta Blockers)",
    );
  });
});

describe("migration 20261218100000_value_set_uses_care_gap_gaps.sql", () => {
  const sql = read("../../supabase/migrations/20261218100000_value_set_uses_care_gap_gaps.sql");
  const base = read("../../supabase/migrations/20261217100000_value_set_uses_care_gaps.sql");
  const fn = (src: string, name: string) => {
    const at = src.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    return src.slice(at, src.indexOf("$$;", at) + 3);
  };
  const careBranch = /\n {4}WHEN 'care_gap' THEN[\s\S]*?(?=\n {4}WHEN 'order_set_suggestion' THEN)/;

  it("changes only the care_gap branches of the validator and the owner check; every other kind is as live", () => {
    expect(fn(sql, "value_set_use_config_valid").replace(careBranch, "")).toBe(
      fn(base, "value_set_use_config_valid").replace(careBranch, ""),
    );
    const ownerOther = (s: string) =>
      fn(s, "value_set_use_owner_valid").replace(
        /\n {4}WHEN 'care_gap' THEN[\s\S]*?(?=\n {4}ELSE true)/,
        "",
      );
    expect(ownerOther(sql)).toBe(ownerOther(base));
  });

  it("the single-gap check is the baseline's, moved into a helper that both the row and each extra gap use", () => {
    const baseBranch = fn(base, "value_set_use_config_valid").match(careBranch)![0];
    const helper = fn(sql, "_vsu_care_gap_entry_valid");
    for (const check of [
      "(c->>'gap_key') ~ '^[a-z0-9][a-z0-9-]{0,63}$'",
      "public._vsu_text(c->'message', 300)",
      "IN ('INFO', 'MODERATE', 'HIGH')",
      "public._vsu_text(c->'condition_set', 300) AND public._vsu_text(c->'expected_set', 300)",
      "BETWEEN 1 AND 3650",
      "public._vsu_int(c->'rule_order')",
      "c->>'condition_scope' IN ('active', 'encounter')",
    ]) {
      expect(helper, check).toContain(check);
      expect(
        baseBranch.replace("~ slug", () => "~ '^[a-z0-9][a-z0-9-]{0,63}$'"),
        check,
      ).toContain(check);
    }
    const branch = fn(sql, "value_set_use_config_valid").match(careBranch)![0];
    expect(branch).toContain("public._vsu_care_gap_entry_valid(c)");
    expect(branch).toContain("public._vsu_care_gap_entry_valid(g) AND NOT (g ? 'gaps')");
    expect(branch).toContain("jsonb_array_length(c->'gaps') NOT BETWEEN 1 AND 10");
    expect(branch).toContain("count(*) = count(DISTINCT k)");
    expect(fn(sql, "value_set_use_owner_valid")).toMatch(
      /WHEN 'care_gap' THEN btrim\(p_name\) IN \(btrim\(coalesce\(c->>'condition_set', ''\)\), btrim\(coalesce\(c->>'expected_set', ''\)\)\)\n {6}AND NOT EXISTS/,
    );
  });

  it("keeps the key, packet_link_use, the type check and every row; writes no data", () => {
    expect(sql).not.toMatch(/FUNCTION public\.packet_link_use/);
    expect(sql).not.toMatch(/value_set_uses_key|ADD CONSTRAINT|DROP CONSTRAINT|CREATE UNIQUE/);
    expect(sql).not.toMatch(/\bINSERT INTO\b|\bUPDATE public\.|DELETE FROM/);
  });
});

/* ------------------------------------------------------------------ */
/*  Catalogue orders and seeds                                         */
/* ------------------------------------------------------------------ */

const WAVE3 = USE_CATALOGUE.filter((o) => o.wave === 3);
const PUBLISHED = ["COPD", "SPEHR Ischemic Stroke", ANTICOAGULANTS];

describe("wave 3 catalogue orders", () => {
  it("are the six new sets, ranked after every earlier order, each with a valid use", () => {
    expect(WAVE3.map((o) => [o.rank, o.name, o.use.use_type, o.vocabulary])).toEqual([
      [35, HRRP, "cohort_tile", "SNOMED CT"],
      [36, VTE_RISK, "care_gap", "SNOMED CT"],
      [37, BETA_BLOCKERS, "care_gap", "RxNorm"],
      [38, ANTIPLATELETS, "care_gap", "RxNorm"],
      [39, P2Y12, "care_gap", "RxNorm"],
      [40, MRA, "care_gap", "RxNorm"],
    ]);
    const earlier = USE_CATALOGUE.filter((o) => o.wave < 3);
    expect(Math.min(...WAVE3.map((o) => o.rank))).toBeGreaterThan(
      Math.max(...earlier.map((o) => o.rank)),
    );
    for (const o of WAVE3) {
      const { spec, reason: why } = readUseSpec({ use: o.use });
      expect(why, o.name).toBeNull();
      expect(spec).toEqual(o.use);
      expect(o.use.value_set_name).toBe(o.name);
    }
    // nothing wave 1/2 already ordered is ordered again
    const names = USE_CATALOGUE.map((o) => normText(o.name));
    expect(new Set(names).size).toBe(names.length);
  });

  it("the HRRP tile adopts the draft HRRP packet and is a tile of the existing strip", () => {
    const hrrp = WAVE3[0];
    expect(hrrp.adopts).toEqual([
      "cms-hospital-readmissions-reduction-program-hrrp-conditions-f4c83ff7",
    ]);
    expect(hrrp.use.consumer).toBe("Cohort Counts Strip");
    const tiles = cohortTilesFromUses([
      ...DEFAULT_COHORT_TILE_USES,
      { ...(hrrp.use as ValueSetUseOf<"cohort_tile">), enabled: true },
    ]);
    expect(tiles.map((t) => [t.key, t.label])).toEqual([
      ["high-acuity", "High-Acuity"],
      ["readmission-risk", "Readmission Risk"],
    ]);
    expect(hrrp.search.terms).toEqual(
      expect.arrayContaining([
        "Acute myocardial infarction",
        "Heart failure",
        "Pneumonia",
        "Chronic obstructive lung disease",
        "Total hip replacement",
        "Total knee replacement",
        "Coronary artery bypass graft",
      ]),
    );
    expect(describeUseSpec(hrrp.use)).toBe('cohort tile "Readmission Risk"');
  });

  it("every gap of the inventory's STRONG list, each owned by its set, naming sets that exist", () => {
    const ordered = new Set(USE_CATALOGUE.map((o) => o.name));
    const uses = [...WAVE3.map((o) => o.use), ...WAVE3_SEEDED_USES].filter(
      (u) => u.use_type === "care_gap",
    );
    const gaps = uses.flatMap((u) =>
      careGapEntriesOf(u.config as never).map((g) => ({ owner: u.value_set_name, ...g })),
    );
    expect(gaps.map((g) => [g.gap_key, g.condition_set, g.expected_set])).toEqual([
      ["vte-prophylaxis", VTE_RISK, ANTICOAGULANTS],
      ["beta-blocker-hf", "SPEHR Heart Failure", BETA_BLOCKERS],
      ["beta-blocker-acs", "SPEHR Acute Coronary Syndrome", BETA_BLOCKERS],
      ["antiplatelet-acs", "SPEHR Acute Coronary Syndrome", ANTIPLATELETS],
      ["antithrombotic-ischemic-stroke", "SPEHR Ischemic Stroke", ANTIPLATELETS],
      ["p2y12-acs", "SPEHR Acute Coronary Syndrome", P2Y12],
      ["mra-hf", "SPEHR Heart Failure", MRA],
      ["acei-arb-hf", "SPEHR Heart Failure", "SPEHR ACE Inhibitors and ARBs"],
      ["maintenance-inhaler-copd", "COPD", "SPEHR Inhaled Anticholinergic Bronchodilators"],
    ]);
    for (const g of gaps) {
      expect([g.condition_set, g.expected_set]).toContain(g.owner);
      for (const n of [g.condition_set, g.expected_set])
        expect(PUBLISHED.includes(n) || ordered.has(n), n).toBe(true);
    }
    for (const u of uses) expect(u.consumer).toBe(CARE_GAPS);
    // no gap key repeats anywhere (wave 2 included)
    const all = [
      ...gaps.map((g) => g.gap_key),
      ...USE_CATALOGUE.filter((o) => o.use.use_type === "care_gap" && o.wave < 3).map(
        (o) => o.use.config.gap_key,
      ),
      ...WAVE2_STEP3_SEEDED_USES.filter((u) => u.use_type === "care_gap").map(
        (u) => u.config.gap_key,
      ),
    ];
    expect(new Set(all).size).toBe(all.length);
  });

  it("are placed as drug lookups (RxNorm) or by name (SNOMED CT) and carry their search plans", () => {
    for (const o of WAVE3) {
      expect(catalogueDependencyRow(o, "d").lookup_mode).toBe(
        o.vocabulary === "RxNorm" ? "drug" : "by_name",
      );
      expect(SEARCH_PLAN_REGISTRY[normText(o.name)]).toEqual(o.search);
    }
    const terms = (n: string) => WAVE3.find((o) => o.name === n)!.search.terms;
    expect(terms(BETA_BLOCKERS)).toEqual(
      expect.arrayContaining(["Metoprolol", "Carvedilol", "Bisoprolol"]),
    );
    expect(terms(ANTIPLATELETS)).toEqual(
      expect.arrayContaining(["Aspirin", "Clopidogrel", "Prasugrel", "Ticagrelor"]),
    );
    expect(terms(P2Y12)).toEqual(["Clopidogrel", "Prasugrel", "Ticagrelor"]);
    expect(terms(MRA)).toEqual(["Spironolactone", "Eplerenone", "Finerenone"]);
  });

  it("go behind every earlier order under the unchanged cap", () => {
    expect(CATALOGUE_WIP_CAP).toBe(10);
    const earlier = new Set(USE_CATALOGUE.filter((o) => o.wave < 3).map((o) => o.name));
    const first = planCatalogueOrders({ deps: [], packets: [], publishedNames: new Set() });
    expect(first.actions.some((a) => a.order.wave === 3)).toBe(false);
    const next = planCatalogueOrders({ deps: [], packets: [], publishedNames: earlier });
    expect(next.actions.filter((a) => a.order.wave === 3).map((a) => a.order.name)).toEqual(
      WAVE3.map((o) => o.name),
    );
    expect(next.actions.findIndex((a) => a.order.wave > 3)).toBeGreaterThanOrEqual(WAVE3.length);
    // the HRRP draft is adopted, not duplicated
    const hrrp = {
      id: "p1",
      slug: "cms-hospital-readmissions-reduction-program-hrrp-conditions-f4c83ff7",
      title: "CMS Hospital Readmissions Reduction Program (HRRP) Conditions",
      status: "draft",
      consumer_ref: { files: [], dependency_names: [] },
    };
    const adopt = planCatalogueOrders({ deps: [], packets: [hrrp], publishedNames: earlier });
    expect(adopt.actions[0]).toMatchObject({ kind: "adopt", order: { name: HRRP } });
  });
});

describe("seed 20261218110000_wave3_care_gaps_seed.sql", () => {
  const sql = read("../../supabase/migrations/20261218110000_wave3_care_gaps_seed.sql");
  const json = JSON.parse(sql.slice(sql.indexOf("$uses$") + 6, sql.lastIndexOf("$uses$")));

  it("holds exactly WAVE3_SEEDED_USES, each a valid single-gap row", () => {
    expect(json).toEqual(WAVE3_SEEDED_USES.map((u) => ({ ...u })));
    for (const u of WAVE3_SEEDED_USES) {
      expect(validateValueSetUse({ ...u, enabled: true }).ok).toBe(true);
      expect("gaps" in u.config).toBe(false);
    }
  });

  it("only inserts uses, never overwriting one", () => {
    expect(sql).toMatch(/ON CONFLICT \(consumer, value_set_name, use_type\) DO NOTHING;/);
    expect(sql).not.toMatch(
      /\bUPDATE public\.|DELETE FROM|INSERT INTO public\.value_set_dependencies/,
    );
  });

  it("no row key is carried twice (catalogue orders, wave 2 seeds and binds, wave 3 seeds)", () => {
    const key = (u: { consumer: string; value_set_name: string; use_type: string }) =>
      `${u.consumer}|${u.value_set_name}|${u.use_type}`;
    const all = [
      ...USE_CATALOGUE.map((o) => key(o.use)),
      ...WAVE2_PUBLISHED_USES.map(key),
      ...WAVE2_STEP3_SEEDED_USES.map(key),
      ...WAVE3_SEEDED_USES.map(key),
    ];
    expect(new Set(all).size).toBe(all.length);
  });
});

/* ------------------------------------------------------------------ */
/*  The gaps on patients                                               */
/* ------------------------------------------------------------------ */

describe("wave 3 gaps on a patient", () => {
  const set = (name: string, codes: string[], vocabulary = "SNOMED CT"): CareGapSet => ({
    name,
    vocabulary,
    codes: codes.map((code) => ({ code, display: `${name} ${code}` })),
  });
  const SETS: Record<string, CareGapSet> = {
    "SPEHR Acute Coronary Syndrome": set("SPEHR Acute Coronary Syndrome", ["394659003"]),
    "SPEHR Heart Failure": set("SPEHR Heart Failure", ["84114007"]),
    "SPEHR Ischemic Stroke": set("SPEHR Ischemic Stroke", ["422504002"]),
    COPD: set("COPD", ["13645005"]),
    [VTE_RISK]: set(VTE_RISK, ["422504002", "84114007", "91302008"]),
    [BETA_BLOCKERS]: set(BETA_BLOCKERS, ["6918", "20352"], "RxNorm"),
    [ANTIPLATELETS]: set(ANTIPLATELETS, ["1191", "32968"], "RxNorm"),
    [P2Y12]: set(P2Y12, ["32968"], "RxNorm"),
    [MRA]: set(MRA, ["9997"], "RxNorm"),
    [ANTICOAGULANTS]: set(ANTICOAGULANTS, ["67108", "5224"], "RxNorm"),
    "SPEHR ACE Inhibitors and ARBs": set("SPEHR ACE Inhibitors and ARBs", ["29046"], "RxNorm"),
    "SPEHR Inhaled Anticholinergic Bronchodilators": set(
      "SPEHR Inhaled Anticholinergic Bronchodilators",
      ["69120"],
      "RxNorm",
    ),
  };
  const uses = [...WAVE3.map((o) => o.use), ...WAVE3_SEEDED_USES]
    .filter((u) => u.use_type === "care_gap")
    .map((u) => {
      const v = validateValueSetUse({ ...u, enabled: true });
      if (!v.ok) throw new Error(v.reason);
      return v.use as ValueSetUseOf<"care_gap">;
    });
  const rules = careGapRules(uses);
  const NOW = "2026-12-18T12:00:00Z";
  const med = (code: string): GapOrder => ({
    codes: [code],
    status: "active",
    at: "2026-12-17T00:00:00Z",
  });
  const gaps = (codes: string[], orders: GapOrder[] = [], sets = SETS) =>
    evaluateCareGaps({
      rules,
      sets: (n) => sets[n],
      conditions: codes.map((code) => ({ code, display: "" })),
      encounterConditions: [],
      orders,
      nowIso: NOW,
    }).map((g) => [g.gapKey, g.status]);

  it("ACS: antiplatelet, P2Y12 and beta-blocker gaps; clopidogrel meets the first two", () => {
    expect(gaps(["394659003"])).toEqual([
      ["antiplatelet-acs", "open"],
      ["p2y12-acs", "open"],
      ["beta-blocker-acs", "open"],
    ]);
    expect(gaps(["394659003"], [med("32968")])).toEqual([
      ["antiplatelet-acs", "met"],
      ["p2y12-acs", "met"],
      ["beta-blocker-acs", "open"],
    ]);
  });

  it("heart failure: VTE, ACE inhibitor/ARB, beta blocker and MRA gaps", () => {
    expect(gaps(["84114007"], [med("29046"), med("67108")])).toEqual([
      ["vte-prophylaxis", "met"],
      ["acei-arb-hf", "met"],
      ["beta-blocker-hf", "open"],
      ["mra-hf", "open"],
    ]);
  });

  it("stroke: the antithrombotic gap (carried by the antiplatelet row) and VTE prophylaxis; COPD: the inhaler gap", () => {
    expect(gaps(["422504002"], [med("1191")])).toEqual([
      ["antithrombotic-ischemic-stroke", "met"],
      ["vte-prophylaxis", "open"],
    ]);
    expect(gaps(["13645005"])).toEqual([["maintenance-inhaler-copd", "open"]]);
  });

  it("silent until both sets of a gap are published", () => {
    const { [BETA_BLOCKERS]: _bb, ...withoutBb } = SETS;
    void _bb;
    expect(gaps(["394659003"], [], withoutBb)).toEqual([
      ["antiplatelet-acs", "open"],
      ["p2y12-acs", "open"],
    ]);
  });
});

/* ------------------------------------------------------------------ */
/*  Operations readers read patients.snomed_codes too                  */
/* ------------------------------------------------------------------ */

describe("diagnosis codes: conditions plus patients.snomed_codes", () => {
  it("helpers: the union, the latest patient row, per-MRN codes", () => {
    expect(patientSnomedCodes({ snomed_codes: [" 1 ", "", null] })).toEqual(["1"]);
    expect(watcherPatientSnomedCodes).toBe(patientSnomedCodes);
    expect([
      ...unionDiagnosisCodes([{ snomed_code: "a" }, { snomed_code: null }], {
        snomed_codes: ["b", "a"],
      }),
    ]).toEqual(["a", "b"]);
    expect([...unionDiagnosisCodes(null, null)]).toEqual([]);
    const latest = latestPatientRowByMrn([
      { mrn: "M1", admission_time: "2026-12-01T00:00:00Z", snomed_codes: ["old"] },
      { mrn: "M1", admission_time: "2026-12-10T00:00:00Z", snomed_codes: ["new"] },
      { mrn: "M1", admission_time: null, snomed_codes: ["none"] },
    ]);
    expect(latest.get("M1")?.snomed_codes).toEqual(["new"]);
    const by = diagnosisCodesByMrn(
      [{ mrn: "M1", snomed_code: "c1" }],
      [
        { mrn: "M1", snomed_codes: ["p1"] },
        { mrn: "M2", snomed_codes: ["p2"] },
      ],
    );
    expect([...by.get("M1")!]).toEqual(["c1", "p1"]);
    expect([...by.get("M2")!]).toEqual(["p2"]);
  });

  it("the banner's loader reads both tables and never throws", async () => {
    const db = makeFakeDb({
      conditions: [{ mrn: "M1", snomed_code: "84114007" }],
      patients: [
        { mrn: "M1", snomed_codes: ["394659003"], admission_time: "2026-12-18T00:00:00Z" },
      ],
    });
    expect([...(await loadDiagnosisCodesForMrn(db, "M1"))]).toEqual(["84114007", "394659003"]);
    expect([...(await loadDiagnosisCodesForMrn(db, ""))]).toEqual([]);
    const broken = {
      from: () => {
        throw new Error("down");
      },
    };
    expect([...(await loadDiagnosisCodesForMrn(broken, "M1"))]).toEqual([]);
  });

  it("consult banner: a trigger code held only on the patient row now matches; a condition match is unchanged", () => {
    const set = [
      { code: "394659003", display: "Acute coronary syndrome" },
      { code: "422504002", display: "Ischemic stroke", recommended_specialty: "Neurology" },
    ];
    // before: conditions only
    expect(consultHitsFor(set, unionDiagnosisCodes([], null))).toEqual([]);
    const hits = consultHitsFor(set, unionDiagnosisCodes([], { snomed_codes: ["394659003"] }));
    expect(hits.map((h) => h.code)).toEqual(["394659003"]);
    const cond = consultHitsFor(set, unionDiagnosisCodes([{ snomed_code: "422504002" }], null));
    expect(cond).toEqual([{ ...set[1] }]);
  });

  it("isolation banner and bed-board badge: a code held only on the patient row now matches", () => {
    const set = [
      { code: "266096002", display: "MRSA infection", precaution_type: "Contact" },
      { code: "56717001", display: "Tuberculosis", precaution_type: "Airborne" },
    ];
    expect(
      isolationHitsFor(set, unionDiagnosisCodes([], { snomed_codes: ["56717001"] })).map(
        (h) => h.precaution_type,
      ),
    ).toEqual(["Airborne"]);
    expect(
      precautionsByMrn(
        set,
        [{ mrn: "M1", snomed_code: "266096002" }],
        [
          { mrn: "M1", snomed_codes: ["56717001"] },
          { mrn: "M2", snomed_codes: ["56717001"] },
          { mrn: "M3", snomed_codes: ["1"] },
        ],
      ),
    ).toEqual({ M1: "Contact", M2: "Airborne" });
    // a code without a precaution type reads "Contact" (as before); no set: nothing
    expect(precautionsByMrn([{ code: "x" }], [{ mrn: "M1", snomed_code: "x" }], [])).toEqual({
      M1: "Contact",
    });
    expect(precautionsByMrn([], [{ mrn: "M1", snomed_code: "x" }], [])).toEqual({});
  });

  it("cohort tile: an admitted patient whose code is only on patients.snomed_codes is counted; condition matches still are", async () => {
    const db = makeFakeDb({
      patients: [
        { mrn: "A", last_name: "Adams", status: "Admitted", snomed_codes: ["394659003"] },
        { mrn: "B", last_name: "Baker", status: "Admitted", snomed_codes: [] },
        { mrn: "C", last_name: "Clark", status: "Admitted", snomed_codes: null },
        { mrn: "D", last_name: "Dent", status: "Discharged", snomed_codes: ["394659003"] },
      ],
      conditions: [
        { mrn: "B", snomed_code: "84114007", clinical_status: "active" },
        { mrn: "C", snomed_code: "84114007", clinical_status: "resolved" },
        { mrn: "D", snomed_code: "84114007", clinical_status: "active" },
      ],
    });
    const codes = async () => ["394659003", "84114007"];
    const out = await loadAdmittedCohort(HRRP, undefined, db, codes);
    expect(out?.map((p) => p.mrn)).toEqual(["A", "B"]);
    expect(out?.[0]).toEqual({
      mrn: "A",
      first_name: undefined,
      last_name: "Adams",
      name: undefined,
      room: undefined,
    });
    expect(await loadAdmittedCohort(HRRP, undefined, db, async () => [])).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  Discharge Conformance dependencies                                 */
/* ------------------------------------------------------------------ */

describe("migration 20261218120000_discharge_conformance_dependencies.sql", () => {
  const sql = read(
    "../../supabase/migrations/20261218120000_discharge_conformance_dependencies.sql",
  );
  const reader = read("./discharge-conformance.ts");
  const names = [
    ...reader
      .slice(reader.indexOf("const VS_NAMES = ["), reader.indexOf("] as const;"))
      .matchAll(/"([^"]+)"/g),
  ].map((m) => m[1]);

  it("adds a dependency row for each of the six sets the conformance check reads", () => {
    expect(names).toEqual([
      "ED Chief Complaints",
      "Chronic Conditions",
      "Medicinal Products",
      "Allergy Substances",
      "Vital Signs Observations",
      "ED Lab Panels",
    ]);
    expect(reader).toContain('consumer: "Discharge Conformance"');
    const insert = sql.slice(sql.indexOf("INSERT INTO public.value_set_dependencies"));
    for (const n of names) {
      expect(insert, n).toContain(`('${n}', 'Discharge FHIR conformance:`);
      expect(sql.slice(0, sql.indexOf("INSERT INTO")), n).toContain(`('${n}')`);
    }
  });

  it("binds to the published set of that name when there is one, and is idempotent", () => {
    expect(sql).toMatch(/v\.name = x\.set_name AND v\.status = 'published'/);
    expect(sql).toMatch(/d\.value_set_id IS NULL/);
    expect(sql).toMatch(
      /WHERE NOT EXISTS \(\s*SELECT 1 FROM public\.value_set_dependencies d\s*WHERE d\.consumer = 'Discharge Conformance' AND d\.value_set_name = x\.set_name\)/,
    );
    expect(sql).not.toMatch(/DELETE FROM|value_set_uses/);
  });
});
