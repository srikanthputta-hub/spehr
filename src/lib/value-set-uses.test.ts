/**
 * value_set_uses: the validator, the fallback rules, and parity. The parity tests read the seed out of the migration
 * itself and run the old hardcoded constants and the seeded rows through the same consumer logic over the same inputs,
 * asserting identical outputs.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readValueSetUses,
  resetUseWarnings,
  resolveUses,
  resolveUsesOfType,
  triggerCodesOf,
  validateValueSetUse,
  type UsesSnapshot,
  type ValueSetUse,
  type ValueSetUseOf,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  DEFAULT_CONDITION_ALERT_USES,
  evaluateConditionAlerts,
  evaluateConditionAlertsFromUses,
  type MatchableValueSet,
} from "../../supabase/functions/_shared/safety-alerts-matching";
import {
  CONDITION_FLAGS,
  DEFAULT_CHART_CHIP_USES,
  chipDefsFromUses,
  conditionFlagsFor,
  type FlagSet,
} from "./condition-flags";
import {
  DEFAULT_CODING_LOOKUP_USES,
  DIAGNOSIS_RULES,
  diagnosisRulesFromUses,
  findRuleForText,
} from "./diagnosis-value-set-map";
import {
  DEFAULT_ORDER_SET_TRIGGER_USES,
  firstTriggerCode,
  matchTriggers,
  setAcsCodes,
  setInfectionCodes,
} from "./cds-order-sets";
import {
  DEFAULT_COHORT_TILES,
  DEFAULT_COHORT_TILE_USES,
  HIGH_ACUITY_VS_NAME,
  cohortTilesFromUses,
} from "@/hooks/useCohortCounts";

const MIGRATION = resolve(__dirname, "../../supabase/migrations/20261215100000_value_set_uses.sql");

function seedRows(): unknown[] {
  const sql = readFileSync(MIGRATION, "utf8");
  const m = sql.match(/\$seed\$([\s\S]*?)\$seed\$/);
  if (!m) throw new Error("seed block not found");
  return JSON.parse(m[1]);
}

const seed = (): ValueSetUse[] =>
  seedRows().map((r) => {
    const v = validateValueSetUse(r);
    if (!v.ok) throw new Error(`invalid seed row: ${v.reason}`);
    return v.use;
  });
function seedOf<T extends ValueSetUse["use_type"]>(t: T): ValueSetUseOf<T>[] {
  return seed().filter((u) => u.use_type === t) as ValueSetUseOf<T>[];
}

const snap = (rows: unknown[]): UsesSnapshot => {
  const s: UsesSnapshot = { source: "table", keys: new Set(), valid: [], invalid: [] };
  for (const r of rows) {
    const o = r as Record<string, unknown>;
    const key = `${o.consumer}|${o.value_set_name}|${o.use_type}`;
    s.keys.add(key);
    const v = validateValueSetUse(r);
    if (v.ok) s.valid.push(v.use);
    else s.invalid.push({ key, reason: v.reason });
  }
  return s;
};

afterEach(() => {
  vi.restoreAllMocks();
  resetUseWarnings();
});

describe("the seed", () => {
  it("is valid and is exactly the built-in defaults", () => {
    const rows = seed();
    expect(rows).toHaveLength(22);
    const defaults: ValueSetUse[] = [
      ...DEFAULT_CHART_CHIP_USES,
      ...DEFAULT_CONDITION_ALERT_USES,
      ...DEFAULT_ORDER_SET_TRIGGER_USES,
      ...DEFAULT_COHORT_TILE_USES,
      ...DEFAULT_CODING_LOOKUP_USES,
    ];
    expect(rows).toEqual(defaults);
  });
});

describe("validateValueSetUse", () => {
  const ok = {
    consumer: "C",
    value_set_name: "S",
    use_type: "chart_chip",
    config: { label: "X", title: "Y", order: 1 },
  };
  it("accepts a well-formed row and defaults enabled to true", () => {
    const v = validateValueSetUse(ok);
    expect(v.ok && v.use.enabled).toBe(true);
  });
  it.each([
    [null, "not an object"],
    [{ ...ok, consumer: " " }, "consumer"],
    [{ ...ok, use_type: "billing" }, "unknown use_type"],
    [{ ...ok, config: [] }, "config must be an object"],
    [{ ...ok, config: { label: "WAY TOO LONG!", title: "Y", order: 1 } }, "label"],
    [{ ...ok, config: { label: "X", title: "Y", order: 1.5 } }, "order"],
    [{ ...ok, enabled: "yes" }, "enabled"],
    [
      {
        ...ok,
        use_type: "condition_alert",
        config: { ...DEFAULT_CONDITION_ALERT_USES[0].config, severity: "LOW" },
      },
      "severity",
    ],
    [
      {
        ...ok,
        use_type: "condition_alert",
        config: { ...DEFAULT_CONDITION_ALERT_USES[0].config, kind: "Drug-Allergy" },
      },
      "kind",
    ],
    [{ ...ok, use_type: "order_set_trigger", config: { order_set_id: "ACS!" } }, "order_set_id"],
    [
      { ...ok, use_type: "coding_lookup", config: { keywords: [], target_code: "1", order: 1 } },
      "keywords",
    ],
    [
      {
        ...ok,
        use_type: "cohort_tile",
        config: { tile_key: "t", label: "L", subtitle: "S", order: 1 },
      },
      "description",
    ],
  ])("rejects %j", (row, why) => {
    const v = validateValueSetUse(row);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toContain(why);
  });
});

describe("fallback rules", () => {
  const defaults = DEFAULT_CHART_CHIP_USES;
  const C = "Patient Condition Flags";

  it("table unavailable -> defaults, warned once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const s: UsesSnapshot = { source: "unavailable", keys: new Set(), valid: [], invalid: [] };
    expect(resolveUses(s, "chart_chip", C, defaults)).toBe(defaults);
    expect(resolveUses(s, "chart_chip", C, defaults)).toBe(defaults);
    expect(resolveUses(null, "chart_chip", C, defaults)).toBe(defaults);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("no rows for this consumer and type -> defaults", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(resolveUses(snap([]), "chart_chip", C, defaults)).toBe(defaults);
    expect(resolveUses(snap(DEFAULT_CODING_LOOKUP_USES), "chart_chip", C, defaults)).toBe(defaults);
  });

  it("an invalid row is replaced by its default; an unknown invalid row is dropped", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const rows = [
      { ...defaults[0], config: { label: "" } },
      ...defaults.slice(1),
      { consumer: C, value_set_name: "New", use_type: "chart_chip", config: {} },
    ];
    const out = resolveUses(snap(rows), "chart_chip", C, defaults);
    expect(out).toHaveLength(defaults.length);
    expect(out).toContainEqual(defaults[0]);
  });

  it("a disabled row is off, with no fallback; a new row adds a chip", () => {
    const rows = [
      { ...defaults[0], enabled: false },
      ...defaults.slice(1),
      {
        consumer: C,
        value_set_name: "Asthma",
        use_type: "chart_chip",
        config: { label: "Asthma", title: "Asthma", order: 90 },
      },
    ];
    const chips = chipDefsFromUses(resolveUses(snap(rows), "chart_chip", C, defaults));
    expect(chips.map((c) => c.label)).toEqual([
      "T2DM",
      "COPD",
      "CAD",
      "AF",
      "GERD",
      "HLD",
      "Stroke",
      "Asthma",
    ]);
  });

  it("resolveUsesOfType covers each consumer separately", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Only the CDS Order Sets consumer has rows: the Safety Alerts Engine one falls back on its own.
    const rows = DEFAULT_ORDER_SET_TRIGGER_USES.filter((u) => u.consumer === "CDS Order Sets");
    const out = resolveUsesOfType(snap(rows), "order_set_trigger", DEFAULT_ORDER_SET_TRIGGER_USES);
    expect(out).toEqual(DEFAULT_ORDER_SET_TRIGGER_USES);
  });

  it("readValueSetUses never throws: an error, a missing table, or a broken client is 'unavailable'", async () => {
    const err = {
      from: () => ({
        select: async () => ({ data: null, error: { message: "relation does not exist" } }),
      }),
    };
    expect((await readValueSetUses(err)).source).toBe("unavailable");
    const boom = {
      from: () => {
        throw new Error("boom");
      },
    };
    expect((await readValueSetUses(boom)).source).toBe("unavailable");
    const good = {
      from: () => ({ select: async () => ({ data: [{ bad: 1 }, ...seedRows()], error: null }) }),
    };
    const s = await readValueSetUses(good);
    expect(s.source).toBe("table");
    expect(s.valid).toHaveLength(22);
    expect(s.invalid).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/*  Parity: old constants vs seeded rows, same inputs, same outputs     */
/* ------------------------------------------------------------------ */

describe("parity: chart chips", () => {
  const sets: FlagSet[] = CONDITION_FLAGS.map((f, i) => ({
    valueSet: f.valueSet,
    codes: new Set([`${i}01`, `${i}02`, "shared"]),
  }));
  const inputs: string[][] = [
    [],
    ["nope"],
    ["shared"],
    ...CONDITION_FLAGS.map((_, i) => [`${i}02`]),
    CONDITION_FLAGS.map((_, i) => ` ${i}01 `),
    ["701", "001", "", "x", "302"],
  ];
  it("identical flags for every input, with all sets, some sets, or none", () => {
    const seeded = chipDefsFromUses(seedOf("chart_chip"));
    expect(seeded).toEqual(CONDITION_FLAGS);
    for (const s of [sets, sets.slice(2, 5), []])
      for (const codes of inputs)
        expect(conditionFlagsFor(codes, s, seeded)).toEqual(conditionFlagsFor(codes, s));
  });
});

describe("parity: condition alerts (rules 3, 4, 5)", () => {
  const vs = (name: string, ...codes: string[]): MatchableValueSet => ({
    name,
    codes: codes.map((code) => ({ code })),
  });
  const full = {
    highAcuity: vs("High-Acuity ED Presentations", "A", "AS", "X"),
    sepsis: vs("Sepsis Indicators", "S", "AS", "SF"),
    slurredSpeech: vs("Slurred speech", "SL", "BOTH", "X"),
    faceWeakness: vs("Weakness of face muscles", "F", "BOTH", "SF"),
  };
  const byName = (o: Partial<typeof full>) => (name: string) =>
    Object.values(o).find((s) => s?.name === name);
  const codes = ["A", "S", "AS", "SL", "F", "BOTH", "SF", "X", "none", ""];
  const condLists = [
    [],
    ...codes.map((c) => [c]),
    codes,
    [...codes].reverse(),
    [...codes, ...codes],
  ].map((l) => l.map((code) => ({ code, display: `d-${code}` })));
  const subsets: Array<Partial<typeof full>> = [
    full,
    {},
    { highAcuity: full.highAcuity },
    { sepsis: full.sepsis, faceWeakness: full.faceWeakness },
    { slurredSpeech: full.slurredSpeech },
  ];

  it("identical drafts (rule, message, code, display, set named) and CRITICAL / Clinical-Acuity", () => {
    const uses = seedOf("condition_alert");
    let compared = 0;
    for (const s of subsets)
      for (const conditions of condLists) {
        const before = evaluateConditionAlerts({ conditions, ...s });
        const after = evaluateConditionAlertsFromUses({ conditions, sets: byName(s), uses });
        expect(after.map(({ severity: _s, kind: _k, ...d }) => d)).toEqual(before);
        for (const d of after)
          expect([d.severity, d.kind]).toEqual(["CRITICAL", "Clinical-Acuity"]);
        compared += before.length;
      }
    expect(compared).toBeGreaterThan(50);
  });
});

describe("parity: admission diagnosis coding", () => {
  const texts = [
    "",
    "  ",
    "Community-acquired pneumonia",
    "PNEUMONIA",
    "Capillary refill delayed",
    "CAP",
    "Acute CVA with HTN",
    "hypertension and afib",
    "New onset AFib",
    "a-fib",
    "high cholesterol",
    "Hyperlipidaemia",
    "ischaemic stroke",
    "stroke, pneumonia",
    "Fall with hip fracture",
    "dyslipidemia; htn",
  ];
  it("the same rule for every text", () => {
    const seeded = diagnosisRulesFromUses(seedOf("coding_lookup"));
    expect(seeded).toEqual(DIAGNOSIS_RULES);
    for (const t of texts) expect(findRuleForText(t, seeded)).toEqual(findRuleForText(t));
  });
});

describe("parity: CDS order-set triggers", () => {
  type Row = { codes: Array<{ code: string; display?: string }> };
  const cds: Record<string, Row> = {
    "Chest pain": {
      codes: [
        { code: "29857009", display: "Chest pain (finding)" },
        { code: "53430007", display: "Pain of breast (finding) " },
        { code: "22253000", display: "Pain (disorder)" },
        { code: " 4568003 ", display: "Retrosternal pain (finding)" },
      ],
    },
    Fever: {
      codes: [
        { code: "386661006", display: "Fever (finding)" },
        { code: "50177009", display: "Fever with chills (disorder)" },
      ],
    },
    "Acute Coronary Syndrome Presentations": {
      codes: [{ code: "57054005", display: "Acute MI (disorder)" }, { code: "" }],
    },
  };
  const safety: Record<string, Row> = {
    "Sepsis Indicators": { codes: [{ code: "91302008" }, { code: " 10001005 " }] },
  };

  // The watcher's hydration as it was before this change (verbatim logic).
  function before() {
    const findingCodes = (row: Row) =>
      row.codes
        .filter((c) => /\(finding\)\s*$/i.test(String(c.display ?? "")))
        .map((c) => String(c.code ?? "").trim())
        .filter(Boolean);
    const acs: string[] = [];
    const infection: string[] = [];
    for (const [name, row] of Object.entries(cds)) {
      if (name === "Acute Coronary Syndrome Presentations")
        acs.push(...row.codes.map((c) => String(c.code ?? "").trim()).filter(Boolean));
      else if (name === "Chest pain") acs.push(...findingCodes(row));
      else if (name === "Fever") infection.push(...findingCodes(row));
    }
    const sepsis = new Set<string>();
    for (const r of safety["Sepsis Indicators"].codes)
      if (r?.code) sepsis.add(String(r.code).trim());
    return { acs, infection, sepsis };
  }

  function after() {
    const by = new Map<string, string[]>();
    for (const u of seedOf("order_set_trigger")) {
      const src = u.consumer === "CDS Order Sets" ? cds : safety;
      const row = src[u.value_set_name];
      if (!row) continue;
      const id = u.config.order_set_id;
      by.set(id, [...(by.get(id) ?? []), ...triggerCodesOf(row, u.config.findings_only)]);
    }
    return {
      acs: by.get("acs") ?? [],
      infection: by.get("infection-workup") ?? [],
      sepsis: new Set(by.get("sepsis-bundle") ?? []),
    };
  }

  it("the same trigger codes and the same suggestions for every input", () => {
    const b = before();
    const a = after();
    expect(new Set(a.acs)).toEqual(new Set(b.acs));
    expect(new Set(a.infection)).toEqual(new Set(b.infection));
    expect(a.sepsis).toEqual(b.sepsis);

    const inputs = [
      [],
      ["29857009"],
      ["53430007"],
      ["22253000", "386661006"],
      ["50177009"],
      ["91302008"],
      ["76571007", "10001005"],
      ["57054005", "4568003", "5758002"],
      ["x", "y"],
    ];
    const run = (s: { acs: string[]; infection: string[]; sepsis: Set<string> }) => {
      setAcsCodes(s.acs);
      setInfectionCodes(s.infection);
      return inputs.map((codes) => {
        const fired = matchTriggers(codes, s.sepsis, new Set());
        return fired.map((id) => [id, firstTriggerCode(codes, id, s.sepsis, new Set())]);
      });
    };
    expect(run(a)).toEqual(run(b));
  });
});

describe("parity: cohort tile", () => {
  it("the seeded tile is the built-in High-Acuity tile and renders the same text", () => {
    const tiles = cohortTilesFromUses(seedOf("cohort_tile"));
    expect(tiles).toEqual(DEFAULT_COHORT_TILES);
    const t = tiles[0];
    expect(t.valueSetName).toBe(HIGH_ACUITY_VS_NAME);
    expect(`Admitted · ${t.label}`).toBe("Admitted · High-Acuity");
    expect(`No ${t.label.toLowerCase()} admissions`).toBe("No high-acuity admissions");
    expect(t.subtitle).toBe("High-Acuity ED Presentations value set");
    expect(`coded to the published "${t.valueSetName}" value set (${t.description}).`).toBe(
      'coded to the published "High Acuity ED Presentations" value set (chest pain, ischemic stroke, cardiac arrest, acute MI, anaphylaxis, acute respiratory failure, GI hemorrhage, altered mental status, cerebrovascular accident).',
    );
  });
});
