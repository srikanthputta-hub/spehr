/**
 * Care gaps (value_set_uses, use_type "care_gap", consumer "Care Gaps"): a patient with a current diagnosis in one set
 * and NO order from another set within a look-back window (ACS without a statin, diabetes without an HbA1c, atrial
 * fibrillation without an anticoagulant).
 *
 *   - "Current" conditions are the ones the drug-condition rules read (safety-alerts-engine.ts): scope "active" = every
 *     active condition row plus patients.snomed_codes; scope "encounter" = active encounter diagnoses plus
 *     patients.snomed_codes.
 *   - An order counts when it is from the expected set (matched on its code; a medication also on its ingredient
 *     code), was placed within `lookback_days`, and was not cancelled, rejected, discontinued or entered in error.
 *     Completed / administered / resulted orders count.
 *   - Which order table is read follows the expected set's vocabulary: RxNorm -> medication_orders, LOINC ->
 *     lab_orders, SNOMED CT -> radiology_orders and procedures, CPT -> procedures; anything else -> all of them.
 *   - A rule is silent until both of its sets are published (resolved by name: bound to "Care Gaps", else the library).
 *
 * Results feed two places: the CDS watcher turns each open gap into a suggestion (once per gap per admission), and the
 * chart's Preventive / Screening widget lists every applicable gap as open or met.
 *
 * `evaluateCareGaps` and the helpers are pure; `loadCareGapsForMrn` reads through a structural client.
 */
import {
  careGapRules,
  resolveUses,
  type CareGapRule,
  type CareGapSeverity,
  type UsesSnapshot,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  extensionalContains,
  mergeCurrentFindings,
  setDisplayFor,
  type CodedFinding,
  type MatchableValueSet,
} from "../../supabase/functions/_shared/safety-alerts-matching";

export const CARE_GAPS_CONSUMER = "Care Gaps";
export const CARE_GAPS_CONSUMER_FILE = "src/lib/care-gaps.ts";

/** A value set as the evaluator needs it. */
export type CareGapSet = MatchableValueSet & { vocabulary?: string | null };

/** An order from any order table, reduced to what a gap needs. */
export type GapOrder = {
  codes: string[];
  status: string | null;
  /** When it was placed (ISO); null counts as inside the window (an undated order is not ignored). */
  at: string | null;
};

export type CareGapResult = {
  gapKey: string;
  message: string;
  severity: CareGapSeverity;
  conditionSet: string;
  expectedSet: string;
  lookbackDays: number;
  /** The current condition that put the patient in the rule. */
  condition: CodedFinding;
  /** "open": no qualifying order; "met": at least one. */
  status: "open" | "met";
};

/** Order statuses that do NOT count as an order having been placed. */
const NOT_PLACED = /cancel|reject|discontinu|void|error|withdrawn|refused|not.?done/i;

/** Does this order count for a gap with this window? Pure. */
export function orderCountsForGap(order: GapOrder, sinceIso: string): boolean {
  if (NOT_PLACED.test(String(order.status ?? ""))) return false;
  if (!order.at) return true;
  const t = Date.parse(order.at);
  return Number.isNaN(t) || t >= Date.parse(sinceIso);
}

/** The ISO time `days` before `nowIso`. Pure. */
export function lookbackStart(nowIso: string, days: number): string {
  return new Date(Date.parse(nowIso) - days * 86_400_000).toISOString();
}

export type OrderSource = "medication_orders" | "lab_orders" | "radiology_orders" | "procedures";
export const ALL_ORDER_SOURCES: OrderSource[] = [
  "medication_orders",
  "lab_orders",
  "radiology_orders",
  "procedures",
];

/** Which order tables hold codes of a set with this vocabulary. Pure. */
export function orderSourcesFor(vocabulary: unknown): OrderSource[] {
  const v = String(vocabulary ?? "")
    .trim()
    .toLowerCase();
  if (v === "rxnorm") return ["medication_orders"];
  if (v === "loinc") return ["lab_orders"];
  if (v === "snomed ct" || v === "snomed") return ["radiology_orders", "procedures"];
  if (v === "cpt") return ["procedures"];
  return ALL_ORDER_SOURCES;
}

/**
 * Every applicable care gap for one patient (a rule applies when one of its current conditions is in its condition
 * set and both sets resolve), open or met, in rule order. Pure.
 */
export function evaluateCareGaps(args: {
  rules: CareGapRule[];
  sets: (name: string) => CareGapSet | undefined;
  conditions: CodedFinding[];
  encounterConditions: CodedFinding[];
  orders: GapOrder[];
  nowIso: string;
}): CareGapResult[] {
  const out: CareGapResult[] = [];
  for (const rule of args.rules) {
    const C = args.sets(rule.conditionSet);
    const E = args.sets(rule.expectedSet);
    if (!C || !E) continue;
    const pool = rule.conditionScope === "encounter" ? args.encounterConditions : args.conditions;
    const cond = pool.find((c) => c.code && extensionalContains(C, c.code));
    if (!cond) continue;
    const since = lookbackStart(args.nowIso, rule.lookbackDays);
    const met = args.orders.some(
      (o) => orderCountsForGap(o, since) && o.codes.some((code) => extensionalContains(E, code)),
    );
    out.push({
      gapKey: rule.gapKey,
      message: rule.message,
      severity: rule.severity,
      conditionSet: rule.conditionSet,
      expectedSet: rule.expectedSet,
      lookbackDays: rule.lookbackDays,
      condition: {
        code: cond.code,
        display: cond.display || setDisplayFor(C, cond.code) || cond.code,
      },
      status: met ? "met" : "open",
    });
  }
  return out;
}

/** The suggestion id a gap is stored and deduped under. */
export const careGapSuggestionId = (gapKey: string) => `care-gap:${gapKey}`;

/** The cds_suggestions row (minus mrn / admission) a gap becomes. Pure. */
export function careGapSuggestion(g: CareGapResult): {
  suggestion_id: string;
  label: string;
  severity: string;
  items: string[];
  trigger_code: string;
  trigger_display: string;
} {
  return {
    suggestion_id: careGapSuggestionId(g.gapKey),
    label: `Care gap: ${g.message}`.slice(0, 320),
    severity: g.severity,
    items: [
      `No order from "${g.expectedSet}" in the last ${g.lookbackDays} day${g.lookbackDays === 1 ? "" : "s"}`,
      `Diagnosis: ${g.condition.display} (${g.conditionSet})`,
    ],
    trigger_code: g.condition.code,
    trigger_display: g.condition.display,
  };
}

/* ------------------------------------------------------------------ */
/*  Reading one patient                                                */
/* ------------------------------------------------------------------ */

/** The part of a Supabase client the loader needs. */
export type GapClient = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (table: string) => any;
};

type AnyRow = Record<string, unknown>;
const str = (v: unknown) => String(v ?? "").trim();

/** Order rows of one table, as GapOrders. Pure. */
export function gapOrdersOf(source: OrderSource, rows: AnyRow[]): GapOrder[] {
  return rows.map((r) => {
    switch (source) {
      case "medication_orders":
        return {
          codes: [str(r.rxnorm_code), str(r.ingredient_rxcui)].filter(Boolean),
          status: (r.status as string | null) ?? null,
          at: (r.created_at as string | null) ?? null,
        };
      case "lab_orders":
        return {
          codes: [str(r.loinc_code)].filter(Boolean),
          status: (r.status as string | null) ?? null,
          at: (r.created_at as string | null) ?? null,
        };
      case "radiology_orders":
        return {
          codes: [str(r.snomed_code)].filter(Boolean),
          status: (r.status as string | null) ?? null,
          at: ((r.ordered_at ?? r.created_at) as string | null) ?? null,
        };
      case "procedures":
        return {
          codes: [str(r.cpt_code), str(r.snomed_code)].filter(Boolean),
          status: (r.status as string | null) ?? null,
          at: ((r.performed_at ?? r.created_at) as string | null) ?? null,
        };
    }
  });
}

const ORDER_QUERY: Record<OrderSource, { columns: string; patient: string }> = {
  medication_orders: {
    columns: "rxnorm_code, ingredient_rxcui, status, created_at",
    patient: "patient_mrn",
  },
  lab_orders: { columns: "loinc_code, status, created_at", patient: "patient_mrn" },
  radiology_orders: {
    columns: "snomed_code, status, ordered_at, created_at",
    patient: "patient_mrn",
  },
  procedures: {
    columns: "cpt_code, snomed_code, status, performed_at, created_at",
    patient: "mrn",
  },
};

export type CareGapDeps = {
  client: GapClient;
  /** The uses snapshot (cached in the app). */
  loadUses: () => Promise<UsesSnapshot | null>;
  /** A published set by name: bound to "Care Gaps", else the library. */
  resolveSets: () => Promise<(name: string) => CareGapSet | undefined>;
  nowIso?: () => string;
};

/**
 * Every applicable care gap for `mrn` (open and met). Empty when there are no rules or nothing applies; never throws.
 * `patient`: the patients row if the caller already has it (snomed_codes is read from it).
 */
export async function loadCareGapsForMrn(
  mrn: string,
  deps: CareGapDeps,
  patient?: { snomed_codes?: unknown } | null,
): Promise<CareGapResult[]> {
  try {
    if (!mrn) return [];
    const rules = careGapRules(
      resolveUses(await deps.loadUses(), "care_gap", CARE_GAPS_CONSUMER, []),
    );
    if (rules.length === 0) return [];
    const sets = await deps.resolveSets();
    const live = rules.filter((r) => sets(r.conditionSet) && sets(r.expectedSet));
    if (live.length === 0) return [];

    let codes: unknown = patient?.snomed_codes;
    if (patient === undefined) {
      const { data: p } = await deps.client
        .from("patients")
        .select("snomed_codes")
        .eq("mrn", mrn)
        .maybeSingle();
      codes = (p as AnyRow | null)?.snomed_codes;
    }
    const { data: condRows } = await deps.client
      .from("conditions")
      .select("snomed_code, snomed_display, display_text, category, clinical_status")
      .eq("mrn", mrn)
      .eq("clinical_status", "active");
    const rows = ((condRows ?? []) as AnyRow[])
      .map((r) => ({
        code: str(r.snomed_code),
        display: str(r.snomed_display ?? r.display_text),
        encounter: str(r.category) === "encounter-diagnosis",
      }))
      .filter((f) => f.code);
    const finding = (f: { code: string; display: string }) => ({
      code: f.code,
      display: f.display,
    });
    const conditions = mergeCurrentFindings(rows.map(finding), codes ?? []);
    const encounterConditions = mergeCurrentFindings(
      rows.filter((r) => r.encounter).map(finding),
      codes ?? [],
    );

    const sources = new Set<OrderSource>();
    for (const r of live)
      for (const s of orderSourcesFor(sets(r.expectedSet)?.vocabulary)) sources.add(s);
    const orders: GapOrder[] = [];
    for (const source of ALL_ORDER_SOURCES.filter((s) => sources.has(s))) {
      const q = ORDER_QUERY[source];
      const { data, error } = await deps.client.from(source).select(q.columns).eq(q.patient, mrn);
      if (error) console.warn(`[care-gaps] ${source} lookup failed`, error.message ?? error);
      orders.push(...gapOrdersOf(source, (data ?? []) as AnyRow[]));
    }
    return evaluateCareGaps({
      rules: live,
      sets,
      conditions,
      encounterConditions,
      orders,
      nowIso: deps.nowIso?.() ?? new Date().toISOString(),
    });
  } catch (e) {
    console.warn("[care-gaps] evaluation failed", e);
    return [];
  }
}

/* ------------------------------------------------------------------ */
/*  The chart's Preventive / Screening widget                          */
/* ------------------------------------------------------------------ */

export type ScreeningRow = { label: string; status: string; tone: "ok" | "due"; title?: string };

/** The widget's text before care gaps existed: shown whenever no care gap applies to the patient. */
export const STATIC_SCREENING_ROWS: ScreeningRow[] = [
  { label: "Influenza Vaccine", status: "Up to date", tone: "ok" },
  { label: "Pneumococcal", status: "Due", tone: "due" },
  { label: "Tobacco Screening", status: "Completed", tone: "ok" },
];

/** The text of a gap message before its first " — " (the short name), at most 60 characters. Pure. */
export function shortGapLabel(message: string): string {
  const head = String(message ?? "")
    .split(" — ")[0]
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
  return head.length > 60 ? `${head.slice(0, 59)}…` : head;
}

/**
 * The widget's rows: one per applicable care gap (open first, then met), or the static rows when none applies.
 * Pure.
 */
export function screeningRows(gaps: CareGapResult[] | null): {
  source: "care_gaps" | "static";
  rows: ScreeningRow[];
} {
  if (!gaps || gaps.length === 0) return { source: "static", rows: STATIC_SCREENING_ROWS };
  const sorted = [
    ...gaps.filter((g) => g.status === "open"),
    ...gaps.filter((g) => g.status === "met"),
  ];
  return {
    source: "care_gaps",
    rows: sorted.map((g) => ({
      label: shortGapLabel(g.message) || g.gapKey,
      status: g.status === "open" ? "Due" : "Met",
      tone: g.status === "open" ? "due" : "ok",
      title: `${g.message} (${g.condition.display}; looks for an order from "${g.expectedSet}" in the last ${g.lookbackDays} days)`,
    })),
  };
}

/**
 * The chart's CDS button text for a cds_suggestions row: its label up to the first " — " (at most 40 characters), or
 * "🔴 ACS Protocol" (the button's old fixed text) when the row has no label. Pure.
 */
export function cdsButtonLabel(label: unknown): string {
  const head = String(label ?? "")
    .split(" — ")[0]
    .trim();
  if (!head) return "🔴 ACS Protocol";
  return head.length > 40 ? `${head.slice(0, 39)}…` : head;
}
