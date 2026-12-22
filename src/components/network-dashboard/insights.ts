/**
 * Phase 2 pages (Quality, Orders, Revenue, Terminology, Compare): what their nd_* functions return, and the pure
 * selectors between that and the charts.
 */
import { FACILITIES, NOT_RECORDED, OTHER } from "./tokens";
import type { LiveWindow } from "@/lib/network-dashboard-search";
import type { Filters } from "./store";
import type { Bar, FacilityStats, FlowRow } from "./selectors";
import { activeFacilities, inWindow } from "./selectors";
import { int, pct, usd, utcTime } from "./format";

/** One query of a page: the last good data, and whether the last refresh failed. */
export type Loaded<T> = { data?: T; failed?: boolean };

type Dims = { fac: string; dept: string; payer: string };
export type QualityEvent = Dims & {
  h: number;
  t: "alert" | "cds" | "critical" | "stopped";
  /** rule, suggestion or test */
  k: string;
  n: number;
  /** still waiting for review, or a suggestion still standing on an admitted patient */
  open?: number;
};
export type QualityCube = {
  as_of: string;
  since: { alert: string | null; cds: string | null; lab: string | null };
  rows: QualityEvent[];
  cohorts: (Dims & { k: string; n: number })[];
};

/** unflagged: the flag is missing or not a known one */
export const FLAGS = ["normal", "low", "high", "critical", "unflagged"] as const;
export type Flag = (typeof FLAGS)[number];
export type OrderRow = Dims & { h: number } & Partial<Record<"med" | "lab" | "rad" | Flag, number>>;
type Windowed<P extends string> = Record<`${P}${LiveWindow}`, number>;
export type OrdersCube = {
  as_of: string;
  since: { lab: string | null };
  median_secs: Partial<Record<"med" | "lab" | "rad", number>>;
  rows: OrderRow[];
  /** Complete per facility: what is not listed by name is in the row "Other". */
  items: ({ t: "med" | "lab" | "rad"; k: string; fac: string } & Windowed<"n">)[];
};

export type RevenueCube = {
  as_of: string;
  charges: ({ fac: string; k: string } & Windowed<"a">)[];
  /** auto: automatic payments among n */
  paid: ({ fac: string } & Windowed<"a"> & Windowed<"n"> & Partial<Windowed<"auto">>)[];
  median_hours_to_pay: number | null;
};

export type ValueSet = {
  name: string;
  status: string;
  vocab: string | null;
  type: string | null;
  published: string | null;
  codes: number;
  /** consumers bound to the set */
  bound: number;
  /** configured uses that name the set, as their own set or in their settings, and the kinds of those uses */
  uses: number;
  kinds: string[];
  /** Consumers record a read at most once per 10 minutes, so this is a floor. */
  reads: number;
  last_read: string | null;
  readers: string[];
  /** safety alerts of the last 24 hours that name the set */
  alerts: number;
};
export type RuleKind = "alert" | "order_set" | "care_gap";
export type TerminologyData = {
  as_of: string;
  /** when the alerts and suggestions behind the 24-hour counts begin */
  since?: { alert: string | null; cds: string | null };
  tracking_since: string | null;
  sets: ValueSet[];
  uses: { kind: string; n: number; waiting: number }[];
  waiting: { name: string; uses: number; kinds: string[]; stage: string | null }[];
  rules: { t: RuleKind; k: string; n: number; ready: boolean }[];
  packets: { status: string; n: number }[];
  requests: { status: string; n: number }[];
  requests_since: string | null;
  findings: { kind: string; status: string; n: number }[];
};

/* ---------- names ---------- */
/** "statin-ischemic-stroke" or "board_alert" to "Statin ischemic stroke", "Board alert": the fallback everywhere. */
export const readable = (k: string) => {
  const s = k.replace(/[-_]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const RULES: Record<string, string> = {
  "rule1-drug-allergy": "Drug and allergy conflict",
  "rule2-anticoag-bleed": "Anticoagulant, bleeding risk",
  "rule3-high-acuity": "High acuity presentation",
  "rule4-sepsis": "Sepsis",
  "rule5-stroke-signs": "Stroke signs",
  "rule6-acute-confusion": "Acute confusion",
  "rule7-hyperglycaemic-crisis": "Hyperglycemic crisis",
  "rule8-qt-prolongation": "QT prolongation",
  "rule9-raas-hyperkalaemia": "RAAS drug, high potassium",
  "rule10-nephrotoxic-ckd": "Nephrotoxic drug in CKD",
  "rule11-renal-dose-ckd": "Renal dosing in CKD",
  "rule12-pulmonary-embolism": "Pulmonary embolism",
  "rule13-duplicate-anticholinergic": "Duplicate anticholinergic",
  "rule14-duplicate-anticoagulant": "Duplicate anticoagulant",
  "rule15-nsaid-raas-aki": "NSAID with RAAS drug",
  "rule16-anticoagulant-acute-stroke": "Anticoagulant in acute stroke",
};
export const ruleLabel = (k: string) => RULES[k] ?? readable(k.replace(/^rule\d+-/, ""));

const SUGGESTIONS: Record<string, string> = {
  acs: "Acute coronary syndrome",
  "infection-workup": "Infection workup",
  "sepsis-bundle": "Sepsis bundle",
  "septic-shock": "Septic shock",
  "acute-ischemic-stroke": "Acute ischemic stroke",
  "pulmonary-embolism": "Pulmonary embolism",
  "dka-hhs": "Hyperglycemic crisis",
};
const GAPS: Record<string, string> = {
  "anticoagulation-af": "No anticoagulant (AF)",
  "acei-arb-hf": "No ACE inhibitor or ARB (heart failure)",
  "maintenance-inhaler-copd": "No maintenance inhaler (COPD)",
  "statin-diabetes": "No statin (diabetes)",
  "statin-ischemic-stroke": "No statin (ischemic stroke)",
};
const GAP = "care-gap:";
export const isCareGap = (k: string) => k.startsWith(GAP);
export const gapLabel = (k: string) => GAPS[k] ?? readable(k);
export const suggestionLabel = (k: string) =>
  isCareGap(k)
    ? `Care gap: ${gapLabel(k.slice(GAP.length)).replace(/^N/, "n")}`
    : (SUGGESTIONS[k] ?? readable(k));

const MODALITIES: Record<string, string> = { XR: "X-ray", US: "Ultrasound" };
export const modalityLabel = (k: string) => MODALITIES[k] ?? k;

const USE_KINDS: Record<string, string> = {
  drug_condition_alert: "Drug and condition alert",
  drug_pair_alert: "Drug pair alert",
  follow_up_rule: "Follow-up rule",
};
export const kindLabel = (k: string) => USE_KINDS[k] ?? readable(k);

/** Packet stages in working order. Withdrawn and rejected packets have left it. */
export const STAGES: [status: string, label: string][] = [
  ["draft", "Draft"],
  ["needs_clinical_decision", "Needs clinical decision"],
  ["ready_to_author", "To author"],
  ["authoring_in_vsac", "Authoring in VSAC"],
  ["submitted_for_steward", "Submitted for steward"],
  ["published", "Published in VSAC"],
  ["imported", "Imported"],
  ["bound", "Bound"],
];
/** Stages where nothing is left to author. */
const FINISHED = ["published", "imported", "bound"];
export const stageLabel = (s: string) => STAGES.find(([k]) => k === s)?.[1] ?? readable(s);
const REQUESTS: Record<string, string> = {
  awaiting_steward: "Awaiting steward",
  authored_in_vsac: "Authored in VSAC",
  clarification_needed: "Needs clarification",
  sent_to_vsac: "Sent to VSAC",
};
export const requestLabel = (k: string) => REQUESTS[k] ?? readable(k);

/* ---------- windows ---------- */
/**
 * The period a figure really covers: "since 20:10 UTC" when its source started inside the window, else
 * "last 24 hours". null when the source is still empty; undefined means the start is not known.
 */
export function coverage(since: string | null | undefined, asOf: string, win: number) {
  if (since === undefined) return `last ${win} hours`;
  if (!since) return null;
  const from = new Date(asOf).getTime() - win * 3_600_000;
  return new Date(since).getTime() > from ? `since ${utcTime(since)} UTC` : `last ${win} hours`;
}
/** Median duration for a KPI: seconds up to 100, else minutes. */
export function duration(secs: number | undefined): { value: string; unit?: string } {
  if (secs === undefined) return { value: "n/a" };
  return secs < 100
    ? { value: String(Math.round(secs)), unit: "sec" }
    : { value: (secs / 60).toFixed(1), unit: "min" };
}

/* ---------- selectors ---------- */
/** Totals per key, largest first, "Not recorded" last. */
export function tally<T>(rows: T[], key: (r: T) => string, get: (r: T) => number): Bar[] {
  const by = new Map<string, number>();
  for (const r of rows) if (get(r)) by.set(key(r), (by.get(key(r)) ?? 0) + get(r));
  return [...by]
    .map(([k, value]) => ({ key: k, value }))
    .sort(
      (a, b) =>
        Number(a.key === NOT_RECORDED) - Number(b.key === NOT_RECORDED) ||
        b.value - a.value ||
        a.key.localeCompare(b.key),
    );
}

/** The largest `max` named items, then one "Other" bar for all the rest, so the bars add up to every order. */
export function topWithOther(bars: Bar[], max = 10): Bar[] {
  const named = bars.filter((b) => b.key !== OTHER);
  const top = named.slice(0, max);
  const sum = (x: Bar[]) => x.reduce((n, b) => n + b.value, 0);
  const rest = sum(bars) - sum(top);
  return rest > 0 ? [...top, { key: OTHER, value: rest }] : top;
}

/** "Top 12 of 18. " in front of a subtitle when a list is cut; empty when it is whole. */
export const topOf = (shown: number, all: number) =>
  shown < all ? `Top ${shown} of ${all}. ` : "";

/** Rows of a facility-only source that are in the facility filter. */
export const inFacilities = <T extends { fac: string }>(rows: T[], f: Filters): T[] => {
  const names = new Set(activeFacilities(f).map((x) => x.name));
  return rows.filter((r) => names.has(r.fac));
};

export type HourPoint = { h: number; total: number } & Record<string, number>;
/** Billed per hour of the window, oldest first, one numeric field per facility key. */
export function billedByHour(rows: FlowRow[], win: number): HourPoint[] {
  const out = Array.from({ length: win }, (_, i) => {
    const p = { h: win - 1 - i, total: 0 } as HourPoint;
    for (const x of FACILITIES) p[x.key] = 0;
    return p;
  });
  for (const r of inWindow(rows, win)) {
    const x = FACILITIES.find((y) => y.name === r.fac);
    if (!x || !r.billed) continue;
    const p = out[win - 1 - r.h];
    p[x.key] += r.billed;
    p.total += r.billed;
  }
  return out;
}

/** Average invoice per department. Departments with fewer than `min` invoices are left out: one bill is no average. */
export function averageInvoice(rows: FlowRow[], min = 5): Bar[] {
  const count = tally(
    rows,
    (r) => r.dept,
    (r) => r.inv ?? 0,
  );
  const billed = new Map(
    tally(
      rows,
      (r) => r.dept,
      (r) => r.billed ?? 0,
    ).map((b) => [b.key, b.value]),
  );
  return count
    .filter((c) => c.key !== NOT_RECORDED && c.value >= min)
    .map((c) => ({ key: c.key, value: (billed.get(c.key) ?? 0) / c.value }))
    .sort((a, b) => b.value - a.value);
}

const CHARGES: Record<string, string> = {
  room: "Room",
  admin: "Admin",
  consultation: "Consult",
  nursing: "Nursing",
  advanced_imaging: "Advanced imaging",
  medication: "Medication",
  imaging: "Imaging",
  lab: "Lab",
  tax: "Tax",
};
export const chargeLabel = (k: string) => CHARGES[k] ?? readable(k);
export type Step = { label: string; value: number; start: number; last: boolean };
/** Charge categories stacked end to end, largest first, then tax, then the total they reach. */
export function billSteps(charges: RevenueCube["charges"], win: LiveWindow): Step[] {
  const parts = tally(
    charges,
    (c) => c.k,
    (c) => Number(c[`a${win}`]),
  );
  parts.sort((a, b) => Number(a.key === "tax") - Number(b.key === "tax"));
  let run = 0;
  const steps = parts.map((p) => {
    const s = { label: chargeLabel(p.key), value: p.value, start: run, last: false };
    run += p.value;
    return s;
  });
  return steps.length ? [...steps, { label: "Total", value: run, start: 0, last: true }] : [];
}

/* ---------- terminology ---------- */
export type SetState = "read" | "firing" | "bound" | "unused" | "retired";
export const SET_STATE: Record<SetState, string> = {
  read: "Read by an engine",
  firing: "In use, not counted",
  bound: "Bound, not read yet",
  unused: "Nothing uses it",
  retired: "Retired",
};
/**
 * How far a set has got. "firing" is a set no counter has seen but an alert names: it works, and only the read
 * counter misses it, so nobody should retire it for having no reads.
 */
export function setState(s: ValueSet): SetState {
  if (s.status !== "published") return "retired";
  if (s.reads > 0) return "read";
  if (s.alerts > 0) return "firing";
  return s.bound > 0 || s.uses > 0 ? "bound" : "unused";
}

export function terminologySummary(t: TerminologyData) {
  const live = t.sets.filter((s) => s.status === "published");
  const count = (p: (s: ValueSet) => boolean) => live.filter(p).length;
  const sum = <T extends { n: number }>(rows: T[], p: (r: T) => boolean = () => true) =>
    rows.filter(p).reduce((n, r) => n + r.n, 0);
  const open = (s: string) => !["resolved", "done", "dismissed"].includes(s);
  return {
    published: live.length,
    retired: t.sets.length - live.length,
    read: count((s) => s.reads > 0),
    bound: count((s) => s.bound > 0),
    withUses: count((s) => s.uses > 0),
    uses: sum(t.uses),
    usesWaiting: t.uses.reduce((n, u) => n + u.waiting, 0),
    steward: sum(t.requests, (r) => r.status === "awaiting_steward"),
    requests: sum(t.requests),
    inPipeline: sum(
      t.packets,
      (p) => STAGES.some(([k]) => k === p.status) && !FINISHED.includes(p.status),
    ),
    finished: sum(t.packets, (p) => FINISHED.includes(p.status)),
    leftPipeline: sum(t.packets, (p) => !STAGES.some(([k]) => k === p.status)),
    findingsOpen: sum(t.findings, (f) => open(f.status)),
    findingsClosed: sum(t.findings, (f) => !open(f.status)),
  };
}

/** Stages in working order with their packets; stages nothing has reached are left out. */
export const pipeline = (packets: TerminologyData["packets"]): Bar[] =>
  STAGES.map(([key]) => ({ key, value: packets.find((p) => p.status === key)?.n ?? 0 })).filter(
    (b) => b.value > 0,
  );

/* ---------- facility compare ---------- */
export type CompareMeasure = {
  label: string;
  get: (s: FacilityStats) => number | null;
  format: (n: number) => string;
  /** A share: its difference is in percentage points, not a percentage of a percentage. */
  share?: true;
};
export const compareMeasures = (
  win: number,
  alerts: (fac: string) => number,
  recalls: (fac: string) => number,
  alertPeriod = "last 24 hours",
): CompareMeasure[] => {
  const share = (a: number, b: number) => (b ? a / b : null);
  const percent = (n: number) => pct(n, 1);
  return [
    {
      label: "Occupancy, now",
      get: (s) => (s.beds ? s.occupancy : null),
      format: percent,
      share: true,
    },
    {
      label: "Past target, now",
      get: (s) => share(s.late, s.census),
      format: percent,
      share: true,
    },
    { label: `Admissions, ${win}h`, get: (s) => s.admissions, format: int },
    { label: "Average stay", get: (s) => s.avgStay, format: (n) => `${n.toFixed(2)} h` },
    {
      label: "Returning patients",
      get: (s) => share(recalls(s.name), s.admissions),
      format: percent,
      share: true,
    },
    { label: `Billed, ${win}h`, get: (s) => s.billed, format: usd },
    { label: "Average invoice", get: (s) => share(s.billed, s.invoices), format: usd },
    {
      label: "Unspecified diagnosis",
      get: (s) => share(s.r69, s.invoices),
      format: percent,
      share: true,
    },
    { label: `Alerts, ${alertPeriod}`, get: (s) => alerts(s.name), format: int },
  ];
};

export type RangeRow = {
  label: string;
  /** position between the lowest (0) and highest (1) facility; everyone at 0.5 when all are equal */
  at: { key: string; name: string; color: string; x: number; text: string }[];
  mean: number;
  meanText: string;
  value: string;
  /**
   * the focus against the facility average (each facility counts the same): "+9%", or "+9 pts" for a share;
   * "average" within half of one
   */
  diff: string;
};
export function rangeRows(
  stats: FacilityStats[],
  measures: CompareMeasure[],
  focus: string,
): RangeRow[] {
  return measures.map((m) => {
    const vals = stats.flatMap((s) => {
      const v = m.get(s);
      return v === null ? [] : [{ s, v }];
    });
    const lo = Math.min(...vals.map((x) => x.v));
    const hi = Math.max(...vals.map((x) => x.v));
    const x = (v: number) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);
    const mean = vals.reduce((n, y) => n + y.v, 0) / (vals.length || 1);
    const me = vals.find((y) => y.s.key === focus)?.v;
    const d =
      me === undefined || !mean ? 0 : Math.round((100 * (me - mean)) / (m.share ? 1 : mean));
    return {
      label: m.label,
      at: vals.map(({ s, v }) => ({
        key: s.key,
        name: s.name,
        color: s.color,
        x: x(v),
        text: m.format(v),
      })),
      mean: x(mean),
      meanText: vals.length ? m.format(mean) : "n/a",
      value: me === undefined ? "n/a" : m.format(me),
      diff:
        me === undefined
          ? ""
          : d === 0
            ? "average"
            : `${d > 0 ? "+" : "−"}${Math.abs(d)}${m.share ? " pts" : "%"}`,
    };
  });
}
