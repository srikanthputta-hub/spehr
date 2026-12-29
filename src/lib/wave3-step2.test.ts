/**
 * Wave 3, step 2 (docs/use-catalogue/wave3.md on claude/wave3-catalogue): the four PROPOSED operations kinds.
 *   - follow_up_rule, discharge_instruction, nursing_task, board_alert: TS validation, the board text, and the
 *     migration's SQL (kept in step with the TS and with the live baseline 20261218100000 / 20261217100000);
 *   - the seed rows (WAVE3_STEP2_SEEDED_USES);
 *   - the evaluators and loaders (operations-uses.ts), the recall decision, the discharge narrative, the board cells.
 * Existing behaviour without rules is checked to be unchanged.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  USE_TYPES,
  boardAlertRules,
  describeUseSpec,
  dischargeInstructionRules,
  followUpRules,
  nursingTaskRules,
  readUseSpec,
  resetUseWarnings,
  validateValueSetUse,
  type UsesSnapshot,
  type ValueSetUse,
  type ValueSetUseOf,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  ANTICOAGULANTS,
  BOARD_ALERT,
  DISCHARGE_INSTRUCTIONS,
  FOLLOW_UP,
  HRRP,
  NURSING_TASKS,
  USE_CATALOGUE,
  WAVE2_PUBLISHED_USES,
  WAVE2_STEP3_SEEDED_USES,
  WAVE3_SEEDED_USES,
  WAVE3_STEP2_SEEDED_USES,
  WAVE4_SEEDED_USES,
} from "../../supabase/functions/_shared/use-catalogue";
import {
  BOARD_ALERT_CONSUMER,
  DISCHARGE_INSTRUCTIONS_CONSUMER,
  FOLLOW_UP_CONSUMER,
  NO_DISCHARGE_EXTRAS,
  NURSING_TASKS_CONSUMER,
  activeMedicationCodes,
  decideRecall,
  followUpAppointmentText,
  followUpDaysFor,
  loadActiveDiagnosisCodes,
  loadBoardExtras,
  loadDischargeExtras,
  loadSetLookup,
  matchBoardAlerts,
  matchDischargeInstructions,
  matchNursingTasks,
  nursingTaskCell,
  pickFollowUpRule,
  type FollowUpMatch,
  type OpsSet,
} from "../../supabase/functions/_shared/operations-uses";
import {
  DEFAULT_FOLLOW_UP_DAYS,
  buildDischargeMarkdown,
  dischargeInstructionLines,
  type NarrativePatient,
} from "../../supabase/functions/_shared/discharge-narrative";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");
afterEach(() => resetUseWarnings());

const NEW_KINDS = [
  "follow_up_rule",
  "discharge_instruction",
  "nursing_task",
  "board_alert",
] as const;

const FU = {
  rule_key: "stroke-neurology",
  label: "ischaemic stroke",
  specialty: "Neurology",
  within_days: 14,
  severity: "HIGH",
};
const DI = {
  instruction_key: "copd-self-care",
  title: "COPD",
  text: "Use your inhalers.",
  audience: "patient",
};
const NT = { task_key: "fall-precautions", label: "Fall precautions", due_hint: "Every shift" };
const BA = { pill_key: "stroke-alert", label: "🧠 Stroke Alert", severity: "critical" };

const reason = (use_type: string, config: Record<string, unknown>) => {
  const v = validateValueSetUse({ consumer: "C", value_set_name: "S", use_type, config });
  return v.ok ? null : v.reason;
};

/* ------------------------------------------------------------------ */
/*  Validation and board text                                          */
/* ------------------------------------------------------------------ */

describe("the four operations kinds: validation", () => {
  it("are use types, after every existing one", () => {
    expect(USE_TYPES.slice(-4)).toEqual([...NEW_KINDS]);
    expect(USE_TYPES.slice(0, 10)).toContain("order_set_suggestion");
  });

  it("follow_up_rule", () => {
    expect(reason("follow_up_rule", FU)).toBeNull();
    expect(reason("follow_up_rule", { ...FU, rule_key: "Bad Key" })).toMatch(/rule_key/);
    expect(reason("follow_up_rule", { ...FU, label: "" })).toMatch(/label/);
    expect(reason("follow_up_rule", { ...FU, specialty: "x".repeat(61) })).toMatch(/specialty/);
    expect(reason("follow_up_rule", { ...FU, within_days: 0 })).toMatch(/within_days/);
    expect(reason("follow_up_rule", { ...FU, within_days: 91 })).toMatch(/within_days/);
    expect(reason("follow_up_rule", { ...FU, within_days: 90 })).toBeNull();
    expect(reason("follow_up_rule", { ...FU, within_days: 7.5 })).toMatch(/within_days/);
    expect(reason("follow_up_rule", { ...FU, severity: "LOW" })).toMatch(/severity/);
  });

  it("discharge_instruction", () => {
    expect(reason("discharge_instruction", DI)).toBeNull();
    expect(reason("discharge_instruction", { ...DI, order: 3 })).toBeNull();
    expect(reason("discharge_instruction", { ...DI, text: "x".repeat(600) })).toBeNull();
    expect(reason("discharge_instruction", { ...DI, text: "x".repeat(601) })).toMatch(/text/);
    expect(reason("discharge_instruction", { ...DI, title: "x".repeat(81) })).toMatch(/title/);
    expect(reason("discharge_instruction", { ...DI, audience: "nurse" })).toMatch(/audience/);
    expect(reason("discharge_instruction", { ...DI, order: "1" })).toMatch(/order/);
    expect(reason("discharge_instruction", { ...DI, order: null })).toMatch(/order/);
  });

  it("nursing_task and board_alert", () => {
    expect(reason("nursing_task", NT)).toBeNull();
    expect(reason("nursing_task", { ...NT, label: "x".repeat(41) })).toMatch(/label/);
    expect(reason("nursing_task", { ...NT, due_hint: undefined })).toMatch(/due_hint/);
    expect(reason("board_alert", BA)).toBeNull();
    expect(reason("board_alert", { ...BA, order: 5 })).toBeNull();
    expect(reason("board_alert", { ...BA, severity: "info" })).toMatch(/severity/);
    expect(reason("board_alert", { ...BA, pill_key: "" })).toMatch(/pill_key/);
  });

  it("belong to no particular set (no owner rule): any value_set_name is fine", () => {
    for (const [t, c] of [
      ["follow_up_rule", FU],
      ["discharge_instruction", DI],
      ["nursing_task", NT],
      ["board_alert", BA],
    ] as const)
      expect(
        validateValueSetUse({ consumer: "X", value_set_name: "Any set", use_type: t, config: c })
          .ok,
      ).toBe(true);
  });

  it("the To author row says what each will drive", () => {
    const say = (use_type: string, config: Record<string, unknown>) => {
      const { spec } = readUseSpec({
        use: { use_type, consumer: "C", value_set_name: "S", config },
      });
      return spec ? `Will drive: ${describeUseSpec(spec)}` : null;
    };
    expect(say("follow_up_rule", FU)).toBe(
      "Will drive: HIGH discharge follow-up (stroke-neurology: Neurology within 14 d)",
    );
    expect(say("discharge_instruction", { ...DI, audience: "patient_and_caregiver" })).toBe(
      'Will drive: discharge instruction "COPD" (patient and caregiver)',
    );
    expect(say("nursing_task", NT)).toBe(
      'Will drive: nursing board task "Fall precautions" (Every shift)',
    );
    expect(say("board_alert", BA)).toBe(
      'Will drive: critical nursing board pill "🧠 Stroke Alert"',
    );
    expect(say("board_alert", { ...BA, severity: "high" })).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/*  The migration                                                      */
/* ------------------------------------------------------------------ */

describe("migration 20261218140000_value_set_uses_operations_kinds.sql", () => {
  const sql = read("../../supabase/migrations/20261218140000_value_set_uses_operations_kinds.sql");
  const baseCfg = read("../../supabase/migrations/20261218100000_value_set_uses_care_gap_gaps.sql");
  const basePlu = read("../../supabase/migrations/20261217100000_value_set_uses_care_gaps.sql");
  const fn = (src: string, name: string) => {
    const at = src.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    return src.slice(at, src.indexOf("$$;", at) + 3);
  };
  const newBranches = /\n {4}WHEN 'follow_up_rule' THEN[\s\S]*?(?=\n {4}ELSE\n)/;

  it("adds the four branches to the validator; every existing kind is the live baseline's", () => {
    const v = fn(sql, "value_set_use_config_valid");
    expect(v).toMatch(newBranches);
    expect(v.replace(newBranches, "")).toBe(fn(baseCfg, "value_set_use_config_valid"));
    const branches = v.match(newBranches)![0];
    for (const t of NEW_KINDS) expect(branches).toContain(`WHEN '${t}' THEN`);
    for (const check of [
      "(c->>'within_days')::int BETWEEN 1 AND 90",
      "IN ('INFO', 'MODERATE', 'HIGH')",
      "public._vsu_text(c->'specialty', 60)",
      "public._vsu_text(c->'text', 600)",
      "IN ('patient', 'caregiver', 'patient_and_caregiver')",
      "public._vsu_text(c->'due_hint', 60)",
      "IN ('critical', 'warning')",
      "coalesce(NOT (c ? 'order') OR public._vsu_int(c->'order'), false)",
    ])
      expect(branches, check).toContain(check);
  });

  it("packet_link_use is the baseline's with the four kinds accepted; the type check lists every kind", () => {
    const list = (s: string) => s.match(/t NOT IN \(([\s\S]*?)\) THEN/)![1].match(/'[a-z_]+'/g);
    const plu = fn(sql, "packet_link_use");
    expect(list(plu)).toEqual([...USE_TYPES].map((t) => `'${t}'`));
    expect(plu.replace(/t NOT IN \([\s\S]*?\) THEN/, "")).toBe(
      fn(basePlu, "packet_link_use").replace(/t NOT IN \([\s\S]*?\) THEN/, ""),
    );
    const check = sql.match(
      /ADD CONSTRAINT value_set_uses_use_type_check CHECK \(use_type IN\s*\(([\s\S]*?)\)\);/,
    )!;
    expect(check[1].match(/'[a-z_]+'/g)).toEqual([...USE_TYPES].map((t) => `'${t}'`));
    expect(sql).toMatch(/DROP CONSTRAINT IF EXISTS value_set_uses_use_type_check/);
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.packet_link_use\(uuid, jsonb, text\) TO anon, authenticated, service_role;/,
    );
  });

  it("leaves the owner check, the key and every row alone", () => {
    expect(sql).not.toMatch(/FUNCTION public\.value_set_use_owner_valid/);
    expect(sql).not.toMatch(/value_set_uses_key|value_set_uses_owner_chk|CREATE UNIQUE/);
    // no data is written outside packet_link_use's own body
    const outside = sql.replace(fn(sql, "packet_link_use"), "");
    expect(outside).not.toMatch(/\bINSERT INTO\b|\bUPDATE public\.|DELETE FROM/);
  });
});

/* ------------------------------------------------------------------ */
/*  Seed                                                               */
/* ------------------------------------------------------------------ */

describe("seed 20261218150000_wave3_operations_uses_seed.sql", () => {
  const sql = read("../../supabase/migrations/20261218150000_wave3_operations_uses_seed.sql");
  const json = JSON.parse(sql.slice(sql.indexOf("$uses$") + 6, sql.lastIndexOf("$uses$")));

  it("holds exactly WAVE3_STEP2_SEEDED_USES, each valid", () => {
    expect(json).toEqual(WAVE3_STEP2_SEEDED_USES.map((u) => ({ ...u })));
    for (const u of WAVE3_STEP2_SEEDED_USES)
      expect(validateValueSetUse({ ...u, enabled: true }), u.value_set_name).toMatchObject({
        ok: true,
      });
  });

  it("only inserts uses, never overwriting one", () => {
    expect(sql).toMatch(/ON CONFLICT \(consumer, value_set_name, use_type\) DO NOTHING;/);
    expect(sql).not.toMatch(
      /\bUPDATE public\.|DELETE FROM|INSERT INTO public\.value_set_dependencies/,
    );
  });

  it("the rows the brief asked for, on sets that exist (published or ordered)", () => {
    const by = (t: string) =>
      WAVE3_STEP2_SEEDED_USES.filter((u) => u.use_type === t).map((u) => u.value_set_name);
    expect(by("follow_up_rule")).toEqual([
      HRRP,
      "Type 2 diabetes mellitus",
      "SPEHR Ischemic Stroke",
    ]);
    expect(by("discharge_instruction")).toEqual([ANTICOAGULANTS, "SPEHR Heart Failure", "COPD"]);
    expect(by("nursing_task")).toEqual([
      "SPEHR Fall Risk Conditions",
      "Fall",
      "SPEHR Ischemic Stroke",
    ]);
    expect(by("board_alert")).toEqual([
      "Sepsis Indicators",
      "SPEHR Acute Coronary Syndrome",
      "SPEHR Ischemic Stroke",
    ]);
    const consumers = new Set(WAVE3_STEP2_SEEDED_USES.map((u) => `${u.use_type}|${u.consumer}`));
    expect([...consumers].sort()).toEqual(
      [
        `board_alert|${BOARD_ALERT}`,
        `discharge_instruction|${DISCHARGE_INSTRUCTIONS}`,
        `follow_up_rule|${FOLLOW_UP}`,
        `nursing_task|${NURSING_TASKS}`,
      ].sort(),
    );
    expect([FOLLOW_UP, DISCHARGE_INSTRUCTIONS, NURSING_TASKS, BOARD_ALERT]).toEqual([
      FOLLOW_UP_CONSUMER,
      DISCHARGE_INSTRUCTIONS_CONSUMER,
      NURSING_TASKS_CONSUMER,
      BOARD_ALERT_CONSUMER,
    ]);
    // published on 2026-12-18 (read-only SELECT), or a catalogue order (wave 1 / wave 3)
    const published = [
      "Anticoagulants",
      "COPD",
      "Fall",
      "Sepsis Indicators",
      "SPEHR Ischemic Stroke",
      "Type 2 diabetes mellitus",
    ];
    const ordered = USE_CATALOGUE.map((o) => o.name);
    for (const u of WAVE3_STEP2_SEEDED_USES)
      expect(
        published.includes(u.value_set_name) || ordered.includes(u.value_set_name),
        u.value_set_name,
      ).toBe(true);
    expect(by("follow_up_rule").filter((n) => ordered.includes(n))).toEqual([HRRP]);
  });

  it("the instruction texts fit; fall precautions is one task on two sets; no key is carried twice", () => {
    for (const u of WAVE3_STEP2_SEEDED_USES.filter((x) => x.use_type === "discharge_instruction"))
      expect(String(u.config.text).length).toBeLessThanOrEqual(600);
    const falls = WAVE3_STEP2_SEEDED_USES.filter((u) => u.config.task_key === "fall-precautions");
    expect(falls).toHaveLength(2);
    expect(falls[0].config).toEqual(falls[1].config);
    const key = (u: { consumer: string; value_set_name: string; use_type: string }) =>
      `${u.consumer}|${u.value_set_name}|${u.use_type}`;
    const all = [
      ...USE_CATALOGUE.map((o) => key(o.use)),
      ...WAVE2_PUBLISHED_USES.map(key),
      ...WAVE2_STEP3_SEEDED_USES.map(key),
      ...WAVE3_SEEDED_USES.map(key),
      ...WAVE4_SEEDED_USES.map(key),
      ...WAVE3_STEP2_SEEDED_USES.map(key),
    ];
    expect(new Set(all).size).toBe(all.length);
  });

  it("the board pills keep the board's own labels and keyword precedence (sepsis, ACS, stroke)", () => {
    const uses = WAVE3_STEP2_SEEDED_USES.filter(
      (u) => u.use_type === "board_alert",
    ) as unknown as ValueSetUseOf<"board_alert">[];
    expect(
      boardAlertRules(uses.map((u) => ({ ...u, enabled: true }))).map((r) => r.config.label),
    ).toEqual(["🚨 Sepsis Watch", "❤️ Cath Lab Alert", "🧠 Stroke Alert"]);
  });
});

/* ------------------------------------------------------------------ */
/*  Evaluators                                                         */
/* ------------------------------------------------------------------ */

const set = (name: string, codes: string[], vocabulary = "SNOMED CT"): OpsSet => ({
  name,
  vocabulary,
  codes: codes.map((code) => ({ code, display: `display ${code}` })),
});
const SETS: Record<string, OpsSet> = {
  HRRP: set("HRRP", ["84114007", "13645005"]),
  T2DM: set("T2DM", ["44054006"]),
  STROKE: set("STROKE", ["422504002"]),
  ANTICOAG: set("ANTICOAG", ["11289", "1364430"], "RxNorm"),
  HF: set("HF", ["84114007"]),
  COPD: set("COPD", ["13645005"]),
  FALLRISK: set("FALLRISK", ["271594007"]),
  FALL: set("FALL", ["1912002"]),
  SEPSIS: set("SEPSIS", ["91302008"]),
  ACS: set("ACS", ["394659003"]),
};
const lookup = (name: string) => SETS[name];
const mkUse = <T extends (typeof NEW_KINDS)[number]>(
  use_type: T,
  value_set_name: string,
  config: Record<string, unknown>,
  consumer = "C",
) => ({ consumer, value_set_name, use_type, config, enabled: true }) as unknown as ValueSetUseOf<T>;

const FU_RULES = followUpRules([
  mkUse("follow_up_rule", "HRRP", {
    ...FU,
    rule_key: "hrrp",
    specialty: "Primary Care",
    within_days: 7,
  }),
  mkUse("follow_up_rule", "T2DM", {
    ...FU,
    rule_key: "dm",
    specialty: "Endocrinology",
    severity: "MODERATE",
  }),
  mkUse("follow_up_rule", "STROKE", FU),
  mkUse("follow_up_rule", "NOT PUBLISHED", { ...FU, rule_key: "ghost", within_days: 1 }),
]);

describe("follow_up_rule: which rule, which day, who", () => {
  it("no matching diagnosis: no rule (and an unpublished set is silent)", () => {
    expect(pickFollowUpRule(FU_RULES, lookup, ["999999"])).toBeNull();
    expect(pickFollowUpRule([], lookup, ["84114007"])).toBeNull();
  });

  it("the shortest window wins, then the higher severity", () => {
    expect(pickFollowUpRule(FU_RULES, lookup, ["44054006"])).toMatchObject({
      ruleKey: "dm",
      specialty: "Endocrinology",
      withinDays: 14,
      code: "44054006",
      display: "display 44054006",
    });
    expect(pickFollowUpRule(FU_RULES, lookup, ["44054006", "84114007"])?.ruleKey).toBe("hrrp");
    // diabetes (MODERATE) and stroke (HIGH) both 14 days: stroke wins
    expect(pickFollowUpRule(FU_RULES, lookup, ["44054006", "422504002"])?.ruleKey).toBe(
      "stroke-neurology",
    );
  });

  it("days: unchanged without a rule; the rule's window, or a sooner stated interval", () => {
    expect(followUpDaysFor(null, null, DEFAULT_FOLLOW_UP_DAYS)).toBe(7);
    expect(followUpDaysFor(null, 21, DEFAULT_FOLLOW_UP_DAYS)).toBe(21);
    const m = pickFollowUpRule(FU_RULES, lookup, ["422504002"]);
    expect(followUpDaysFor(m, null, DEFAULT_FOLLOW_UP_DAYS)).toBe(14);
    expect(followUpDaysFor(m, 7, DEFAULT_FOLLOW_UP_DAYS)).toBe(7);
    expect(followUpDaysFor(m, 30, DEFAULT_FOLLOW_UP_DAYS)).toBe(14);
  });

  it("appointment text: the PCP for a primary-care rule, else the specialty clinic", () => {
    const stroke = pickFollowUpRule(FU_RULES, lookup, ["422504002"]) as FollowUpMatch;
    expect(followUpAppointmentText(stroke, "Dr. Lee", 14)).toEqual({
      practitioner: "Neurology clinic",
      description: "Post-discharge Neurology follow-up within 14 days: ischaemic stroke",
    });
    const hrrp = pickFollowUpRule(FU_RULES, lookup, ["84114007"]) as FollowUpMatch;
    expect(followUpAppointmentText(hrrp, "Dr. Lee", 7).practitioner).toBe("Dr. Lee");
    expect(followUpAppointmentText(hrrp, "", 7).practitioner).toBeNull();
  });
});

describe("decideRecall: the old logic without a rule, no coin flip with one", () => {
  const base = {
    recallEnabled: true,
    recallRate: 0.3,
    roll: 0.1,
    admissionSource: "ed",
    facility: "Memorial Hospital",
    followUp: null,
    days: 7,
    primaryCarePhysician: "Dr. Lee",
    chiefComplaint: "chest pain",
  };
  const stroke = pickFollowUpRule(FU_RULES, lookup, ["422504002"]);

  it("without a rule: exactly the old checks and text", () => {
    expect(decideRecall(base)).toEqual({
      schedule: true,
      source: "default",
      days: 7,
      practitioner: "Dr. Lee",
      description: "Post-discharge follow-up for chest pain",
    });
    expect(decideRecall({ ...base, chiefComplaint: null })).toMatchObject({
      description: "Post-discharge follow-up for recent admission",
    });
    expect(decideRecall({ ...base, primaryCarePhysician: null })).toMatchObject({
      practitioner: null,
    });
    expect(decideRecall({ ...base, roll: 0.3 })).toEqual({ schedule: false, reason: "coin_flip" });
    expect(decideRecall({ ...base, roll: 0.95 })).toEqual({ schedule: false, reason: "coin_flip" });
    expect(decideRecall({ ...base, recallEnabled: false })).toEqual({
      schedule: false,
      reason: "disabled",
    });
    expect(decideRecall({ ...base, admissionSource: "recall" })).toEqual({
      schedule: false,
      reason: "recall_admission",
    });
    expect(decideRecall({ ...base, facility: null })).toEqual({
      schedule: false,
      reason: "no_facility",
    });
  });

  it("with a rule: booked whatever the roll, with the rule's specialty; the other checks stay", () => {
    expect(decideRecall({ ...base, roll: 0.99, followUp: stroke, days: 14 })).toEqual({
      schedule: true,
      source: "rule",
      days: 14,
      practitioner: "Neurology clinic",
      description: "Post-discharge Neurology follow-up within 14 days: ischaemic stroke",
    });
    expect(decideRecall({ ...base, followUp: stroke, recallEnabled: false }).schedule).toBe(false);
    expect(decideRecall({ ...base, followUp: stroke, admissionSource: "recall" }).schedule).toBe(
      false,
    );
    expect(decideRecall({ ...base, followUp: stroke, facility: "" }).schedule).toBe(false);
  });
});

describe("discharge_instruction, nursing_task, board_alert evaluators", () => {
  const DI_RULES = dischargeInstructionRules([
    mkUse("discharge_instruction", "COPD", { ...DI, order: 30 }),
    mkUse("discharge_instruction", "ANTICOAG", {
      ...DI,
      instruction_key: "anticoag",
      title: "Blood thinner",
      order: 10,
    }),
    mkUse("discharge_instruction", "HF", { ...DI, instruction_key: "hf", title: "HF" }),
  ]);

  it("instructions: RxNorm sets match medication codes, other sets diagnoses; in order, one per key", () => {
    expect(DI_RULES.map((r) => r.config.instruction_key)).toEqual([
      "anticoag",
      "copd-self-care",
      "hf",
    ]);
    const hits = (dx: string[], meds: string[]) =>
      matchDischargeInstructions(DI_RULES, lookup, {
        diagnosisCodes: dx,
        medicationCodes: meds,
      }).map((m) => m.key);
    expect(hits([], [])).toEqual([]);
    expect(hits(["13645005"], ["11289"])).toEqual(["anticoag", "copd-self-care"]);
    // a medication code is never matched against a diagnosis set, nor a diagnosis against a drug set
    expect(hits(["11289"], ["13645005"])).toEqual([]);
    expect(hits(["84114007"], [])).toEqual(["hf"]);
  });

  it("medication codes: rxnorm and ingredient codes of orders that were not rejected or stopped", () => {
    expect(
      activeMedicationCodes([
        { rxnorm_code: "855332", ingredient_rxcui: "11289", status: "Administered" },
        { rxnorm_code: "1364445", ingredient_rxcui: "1364430", status: "REJECTED_SAFETY_ALERT" },
        { rxnorm_code: " ", ingredient_rxcui: null, status: null },
      ]),
    ).toEqual(["855332", "11289"]);
    expect(activeMedicationCodes(null)).toEqual([]);
  });

  it("tasks: one per key across sets, in order; the cell joins the labels or keeps the dash", () => {
    const rules = nursingTaskRules([
      mkUse("nursing_task", "STROKE", {
        task_key: "aspiration",
        label: "Aspiration precautions",
        due_hint: "Before oral intake",
        order: 20,
      }),
      mkUse("nursing_task", "FALLRISK", { ...NT, order: 10 }),
      mkUse("nursing_task", "FALL", { ...NT, order: 10 }),
    ]);
    const tasks = matchNursingTasks(rules, lookup, ["1912002", "271594007", "422504002"]);
    expect(tasks.map((t) => t.key)).toEqual(["fall-precautions", "aspiration"]);
    expect(nursingTaskCell(tasks)).toBe("Fall precautions · Aspiration precautions");
    expect(nursingTaskCell([])).toBe("—");
    expect(nursingTaskCell(null)).toBe("—");
    expect(matchNursingTasks(rules, lookup, ["000"])).toEqual([]);
  });

  it("pills: every match, critical before warning, then order", () => {
    const rules = boardAlertRules([
      mkUse("board_alert", "STROKE", { ...BA, order: 30 }),
      mkUse("board_alert", "ACS", {
        pill_key: "acs",
        label: "Cath",
        severity: "warning",
        order: 1,
      }),
      mkUse("board_alert", "SEPSIS", {
        pill_key: "sepsis",
        label: "Sepsis",
        severity: "critical",
        order: 10,
      }),
    ]);
    const keys = (codes: string[]) => matchBoardAlerts(rules, lookup, codes).map((a) => a.key);
    expect(keys(["422504002", "91302008"])).toEqual(["sepsis", "stroke-alert"]);
    expect(keys(["422504002", "394659003"])).toEqual(["stroke-alert", "acs"]);
    expect(matchBoardAlerts(rules, lookup, ["394659003"])[0]).toMatchObject({
      key: "acs",
      severity: "warning",
      code: "394659003",
    });
    expect(keys([])).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  The discharge narrative                                            */
/* ------------------------------------------------------------------ */

describe("buildDischargeMarkdown with coded extras", () => {
  const patient: NarrativePatient = {
    first_name: "Ann",
    last_name: "Test",
    name: null,
    mrn: "MRN-1",
    age: 70,
    gender: "female",
    chief_complaint: "weakness",
    admission_time: "2026-12-10T10:00:00Z",
    discharge_time: "2026-12-12T10:00:00Z",
    icd10_codes: null,
    snomed_codes: ["422504002"],
    diagnosis: "Acute ischemic stroke",
    past_medical_history: null,
    past_surgical_history: null,
    primary_care_physician: "Dr. Lee",
  };
  const build = (days?: number, extras?: Parameters<typeof buildDischargeMarkdown>[10]) =>
    buildDischargeMarkdown(patient, [], [], [], [], [], null, null, [], days, extras);

  it("no extras (absent, null or empty): exactly the old text", () => {
    const old = build();
    expect(build(DEFAULT_FOLLOW_UP_DAYS, null)).toBe(old);
    expect(build(DEFAULT_FOLLOW_UP_DAYS, NO_DISCHARGE_EXTRAS)).toBe(old);
    expect(old).toContain("- Schedule follow-up with **Dr. Lee** within 7 days of discharge.");
  });

  it("a rule names the specialty and window; instructions are appended after the generic lines", () => {
    const stroke = pickFollowUpRule(FU_RULES, lookup, ["422504002"]);
    const md = build(14, {
      followUp: stroke,
      instructions: [
        {
          key: "hf",
          title: "Heart failure",
          text: "Weigh yourself\n every morning.",
          audience: "patient_and_caregiver",
          setName: "HF",
        },
      ],
    });
    const old = build();
    expect(md).toContain(
      "- Schedule follow-up with **Neurology** within 14 days of discharge (ischaemic stroke).",
    );
    expect(md).not.toContain("within 7 days");
    expect(
      md.endsWith("- **Heart failure** (patient and caregivers): Weigh yourself every morning."),
    ).toBe(true);
    // everything else is the old text
    const strip = (s: string) =>
      s
        .split("\n")
        .filter(
          (l) => !l.startsWith("- Schedule follow-up with") && !l.startsWith("- **Heart failure**"),
        )
        .join("\n");
    expect(strip(md)).toBe(strip(old));
  });

  it("a primary-care rule keeps the PCP's name", () => {
    const hrrp = pickFollowUpRule(FU_RULES, lookup, ["84114007"]);
    expect(build(7, { followUp: hrrp, instructions: [] })).toContain(
      "- Schedule follow-up with **Dr. Lee (Primary Care)** within 7 days of discharge (ischaemic stroke).",
    );
  });

  it("instruction lines", () => {
    expect(dischargeInstructionLines([])).toEqual([]);
    expect(
      dischargeInstructionLines([
        { key: "a", title: "A", text: "t", audience: "caregiver", setName: "S" },
        { key: "b", title: "B", text: "u", audience: "patient", setName: "S" },
      ]),
    ).toEqual(["- **A** (for caregivers): t", "- **B**: u"]);
  });
});

/* ------------------------------------------------------------------ */
/*  Loaders (fake client)                                              */
/* ------------------------------------------------------------------ */

type Row = Record<string, unknown>;
function fakeClient(tables: Record<string, Row[]>, opts: { throwOn?: string } = {}) {
  const reads: string[] = [];
  const client = {
    from(table: string) {
      reads.push(table);
      if (opts.throwOn === table) throw new Error("boom");
      let rows = [...(tables[table] ?? [])];
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          rows = rows.filter((r) => r[c] === v);
          return q;
        },
        in: (c: string, vs: unknown[]) => {
          rows = rows.filter((r) => vs.includes(r[c]));
          return q;
        },
        then: (res: (v: { data: Row[]; error: null }) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(res),
      };
      return q;
    },
  };
  return { client, reads };
}
const usesRow = (u: Record<string, unknown>) => ({ enabled: true, ...u });
const lib = (name: string, codes: string[], vocabulary = "SNOMED CT") => ({
  name,
  vocabulary,
  status: "published",
  codes: codes.map((code) => ({ code })),
});

describe("loaders", () => {
  it("set lookup: bound to the consumer first, else the published library; unpublished binds ignored", async () => {
    const { client } = fakeClient({
      value_set_dependencies: [
        {
          consumer: "Nursing Board Tasks",
          value_set_name: "Fall",
          custom_value_sets: lib("Fall v2", ["1"]),
        },
        {
          consumer: "Nursing Board Tasks",
          value_set_name: "Stroke",
          custom_value_sets: { ...lib("Stroke", ["2"]), status: "draft" },
        },
        { consumer: "Other", value_set_name: "COPD", custom_value_sets: lib("COPD x", ["9"]) },
      ],
      custom_value_sets: [lib("Fall", ["7"]), lib("Stroke", ["3"]), lib("COPD", ["4"])],
    });
    const look = await loadSetLookup(client, "Nursing Board Tasks", [
      "Fall",
      "Stroke",
      "COPD",
      "Nope",
    ]);
    expect(look("Fall")?.codes?.map((c) => c.code)).toEqual(["1"]);
    expect(look("Stroke")?.codes?.map((c) => c.code)).toEqual(["3"]);
    expect(look("COPD")?.codes?.map((c) => c.code)).toEqual(["4"]);
    expect(look("Nope")).toBeUndefined();
    expect((await loadSetLookup(client, "X", []))("Fall")).toBeUndefined();
  });

  it("diagnosis codes: active conditions plus patients.snomed_codes", async () => {
    const { client } = fakeClient({
      conditions: [
        { mrn: "A", snomed_code: "1", clinical_status: "active" },
        { mrn: "A", snomed_code: "2", clinical_status: "resolved" },
        { mrn: "B", snomed_code: "3", clinical_status: "active" },
      ],
    });
    const m = await loadActiveDiagnosisCodes(client, [
      { mrn: "A", snomed_codes: ["5", " "] },
      { mrn: "C", snomed_codes: null },
    ]);
    expect([...(m.get("A") ?? [])]).toEqual(["1", "5"]);
    expect(m.has("B")).toBe(false);
    expect(m.has("C")).toBe(false);
  });

  const stroke = lib("SPEHR Ischemic Stroke", ["422504002"]);
  const anticoag = lib("Anticoagulants", ["11289"], "RxNorm");
  const usesTable = [
    usesRow({
      consumer: FOLLOW_UP_CONSUMER,
      value_set_name: "SPEHR Ischemic Stroke",
      use_type: "follow_up_rule",
      config: FU,
    }),
    usesRow({
      consumer: DISCHARGE_INSTRUCTIONS_CONSUMER,
      value_set_name: "Anticoagulants",
      use_type: "discharge_instruction",
      config: { ...DI, instruction_key: "anticoag", title: "Blood thinner" },
    }),
    usesRow({
      consumer: NURSING_TASKS_CONSUMER,
      value_set_name: "SPEHR Ischemic Stroke",
      use_type: "nursing_task",
      config: NT,
    }),
    usesRow({
      consumer: BOARD_ALERT_CONSUMER,
      value_set_name: "SPEHR Ischemic Stroke",
      use_type: "board_alert",
      config: BA,
    }),
  ];

  it("discharge extras: no rows, no further reads, no change", async () => {
    const { client, reads } = fakeClient({ value_set_uses: [] });
    expect(await loadDischargeExtras(client, { mrn: "A", patient: null, meds: [] })).toEqual(
      NO_DISCHARGE_EXTRAS,
    );
    expect(reads).toEqual(["value_set_uses"]);
    const empty: UsesSnapshot = { source: "unavailable", keys: new Set(), valid: [], invalid: [] };
    expect(await loadDischargeExtras(client, { mrn: "A", patient: null, snapshot: empty })).toEqual(
      NO_DISCHARGE_EXTRAS,
    );
  });

  it("discharge extras: the stroke rule from an admission code; anticoagulant counselling from an order", async () => {
    const { client } = fakeClient({
      value_set_uses: usesTable,
      custom_value_sets: [stroke, anticoag],
      conditions: [],
      medication_orders: [
        {
          patient_mrn: "A",
          rxnorm_code: "855332",
          ingredient_rxcui: "11289",
          status: "Administered",
        },
      ],
    });
    const x = await loadDischargeExtras(client, {
      mrn: "A",
      patient: { snomed_codes: ["422504002"] },
    });
    expect(x.followUp).toMatchObject({
      ruleKey: "stroke-neurology",
      specialty: "Neurology",
      withinDays: 14,
    });
    expect(x.instructions.map((i) => i.key)).toEqual(["anticoag"]);
    const none = await loadDischargeExtras(client, {
      mrn: "A",
      patient: { snomed_codes: [] },
      meds: [{ rxnorm_code: "1", status: "Administered" }],
    });
    expect(none).toEqual({ followUp: null, instructions: [] });
  });

  it("discharge extras never throw", async () => {
    const { client } = fakeClient({ value_set_uses: usesTable }, { throwOn: "conditions" });
    const x = await loadDischargeExtras(client, {
      mrn: "A",
      patient: { snomed_codes: ["422504002"] },
      meds: [],
    });
    expect(x.followUp).toBeNull(); // the stroke set is not published in this client
    const bad = {
      from: () => {
        throw new Error("down");
      },
    };
    expect(await loadDischargeExtras(bad, { mrn: "A", patient: null, meds: [] })).toEqual(
      NO_DISCHARGE_EXTRAS,
    );
  });

  it("board extras: tasks and the coded pill per MRN; nothing for a patient without codes", async () => {
    const { client } = fakeClient({
      value_set_uses: usesTable,
      custom_value_sets: [stroke],
      conditions: [{ mrn: "B", snomed_code: "422504002", clinical_status: "active" }],
    });
    const m = await loadBoardExtras(client, [
      { mrn: "A", snomed_codes: ["422504002"] },
      { mrn: "B", snomed_codes: null },
      { mrn: "C", snomed_codes: ["1"] },
    ]);
    expect([...m.keys()].sort()).toEqual(["A", "B"]);
    expect(m.get("A")?.tasks.map((t) => t.key)).toEqual(["fall-precautions"]);
    expect(m.get("B")?.alerts[0]).toMatchObject({
      key: "stroke-alert",
      label: "🧠 Stroke Alert",
      severity: "critical",
    });
    const { client: none, reads } = fakeClient({ value_set_uses: [] });
    expect((await loadBoardExtras(none, [{ mrn: "A", snomed_codes: ["422504002"] }])).size).toBe(0);
    expect(reads).toEqual(["value_set_uses"]);
    expect((await loadBoardExtras(none, [])).size).toBe(0);
  });

  it("board extras: a rule that could not be read is reported, not taken for no alert", async () => {
    const failing = (table: string) => ({
      from: (t: string) => {
        const res =
          t === table
            ? { data: null, error: { message: "offline" } }
            : { data: t === "value_set_uses" ? usesTable : [], error: null };
        const q: Record<string, unknown> = {
          then: (ok: (r: unknown) => unknown) => Promise.resolve(res).then(ok),
        };
        for (const f of ["select", "eq", "in"]) q[f] = () => q;
        return q;
      },
    });
    for (const table of ["value_set_uses", "custom_value_sets", "conditions"]) {
      const errors: string[] = [];
      await loadBoardExtras(failing(table), [{ mrn: "A", snomed_codes: ["1"] }], undefined, (m) =>
        errors.push(m),
      );
      expect(errors.join(), table).toContain("offline");
    }
    const errors: string[] = [];
    await loadBoardExtras(failing("none"), [{ mrn: "A" }], undefined, (m) => errors.push(m));
    expect(errors).toEqual([]);
  });
});
