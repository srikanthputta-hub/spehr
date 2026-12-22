/** The 7 and 30-day windows: what nd_history and nd_history_dims return, and the pure steps from that to the charts. */
import { activeFacilities, total, type Bar } from "./selectors";
import { tally } from "./insights";
import type { Filters } from "./store";
import { FACILITIES, NOT_RECORDED, type FacilityInfo } from "./tokens";
import { dayLabel, plural, utcTime } from "./format";

const HOUR = 3_600_000;

export type HistoryPoint = {
  /** start of the bucket */
  t: string;
  fac: string;
  /** hours with data in the bucket; fewer than `step` when it is unfinished */
  hrs: number;
  /* averages over the bucket */
  census: number | null;
  census_max: number | null;
  beds: number | null;
  occupied: number | null;
  overdue: number | null;
  /* last value in the bucket */
  ar_open: number | null;
  alerts_open: number | null;
  /* totals */
  adm: number;
  recall: number;
  dis: number;
  los_sum: number;
  inv: number;
  billed: number;
  collected: number;
  r69: number;
  med: number;
  lab: number;
  rad: number;
  critical: number;
  alerts: number;
};
export type PriorMetric = "adm" | "dis" | "billed" | "med" | "lab" | "rad" | "alerts";
export type History = {
  as_of: string;
  days: number;
  from: string | null;
  to: string | null;
  hours: number;
  approx_hours: number;
  /** bucket size in hours */
  step: number;
  points: HistoryPoint[];
  prior: ({ fac: string; hrs: number } & Record<PriorMetric, number>)[];
};
export type Dimension = "department" | "payer" | "alert_rule" | "charge_category";
export type DimHistory = {
  as_of: string;
  days: number;
  first_day: string | null;
  last_day: string | null;
  days_covered: number;
  rows: { dim: Dimension; key: string; fac: string; m: Record<string, number> }[];
};

/* ---------- what the figures cover ---------- */
const ms = (t: string) => new Date(t).getTime();
/** Hours from the first to the last snapshot, gaps included. */
export const spanHours = (h: History) => (h.from && h.to ? (ms(h.to) - ms(h.from)) / HOUR : 0);
export const isComplete = (h: History) => h.hours >= h.days * 24;

/** "7 days" for a full window; otherwise the time there really is, "27 hours" or "3 days 4 hours". */
export function spanLabel(h: History): string {
  const span = spanHours(h);
  if (span >= h.days * 24) return `${h.days} days`;
  if (span <= 48) return plural(span, "hour");
  const rest = span % 24;
  return plural(Math.floor(span / 24), "day") + (rest ? ` ${plural(rest, "hour")}` : "");
}
/** "21 Dec 07:00" */
export const stamp = (t: string | number) => {
  const iso = new Date(t).toISOString();
  return `${dayLabel(iso)} ${iso.slice(11, 16)}`;
};

/** Everything a reader must know before trusting the figures. Empty for a full window without gaps. */
export function historyNotes(h: History): string[] {
  if (!h.from || !h.to) return [];
  const out: string[] = [];
  const span = spanHours(h);
  if (span < h.days * 24)
    out.push(
      `Only ${spanLabel(h)} of the ${h.days} days asked for ${span === 1 ? "is" : "are"} recorded. Hourly snapshots start at ${stamp(h.from)} UTC, and the window fills up by itself.`,
    );
  if (span > h.hours)
    out.push(`${plural(span - h.hours, "hour")} in between have no snapshot and are left blank.`);
  if (h.approx_hours > 0)
    out.push(
      `Census, past target and open receivables of ${plural(h.approx_hours, "hour")} were worked out afterwards from timestamps.`,
    );
  // The snapshot of an hour lands two minutes after it ends.
  const late = Math.floor((ms(h.as_of) - ms(h.to)) / HOUR);
  if (late >= 2)
    out.push(`The last snapshot is ${late} hours old. The hourly job may have stopped.`);
  return out;
}

/** "Finished UTC days, 16 Dec to 22 Dec (7 of 7)" */
export const dimsPeriod = (d: DimHistory) =>
  d.first_day && d.last_day
    ? `Finished UTC days, ${d.first_day === d.last_day ? dayLabel(d.first_day) : `${dayLabel(d.first_day)} to ${dayLabel(d.last_day)}`} (${d.days_covered} of ${d.days})`
    : "Finished UTC days";

/* ---------- time axis ---------- */
/** Every bucket from first to last, the ones without a snapshot included. */
export function bucketTimes(h: History): string[] {
  if (!h.points.length) return [];
  const all = h.points.map((p) => ms(p.t));
  const out: string[] = [];
  for (let t = Math.min(...all); t <= Math.max(...all); t += h.step * HOUR)
    out.push(new Date(t).toISOString());
  return out;
}
/** Axis label: the day at midnight, the clock at 6-hour marks when buckets are single hours, blank in between. */
export function axisLabel(t: string, step: number, index: number, count: number): string {
  if (step === 24) return index % Math.ceil(count / 7) === 0 ? dayLabel(t) : "";
  if (utcTime(t) === "00:00") return dayLabel(t);
  return step === 1 && new Date(t).getUTCHours() % 6 === 0 ? utcTime(t) : "";
}
/** "21 Dec, 06:00 to 12:00 UTC (3 of 6 hours)" */
export function bucketLabel(t: string, step: number, hrs: number): string {
  const name =
    step === 24
      ? `${dayLabel(t)}, UTC day`
      : `${dayLabel(t)}, ${utcTime(t)} to ${utcTime(ms(t) + step * HOUR)} UTC`;
  return hrs === 0
    ? `${name} (no snapshot)`
    : hrs < step
      ? `${name} (${hrs} of ${step} hours)`
      : name;
}

/* ---------- series ---------- */
type Get = (p: HistoryPoint) => number | null;
/** One value per series key; null where no snapshot exists, so a gap is never drawn as zero. */
export type TrendPoint = {
  t: string;
  axis: string;
  label: string;
  total: number | null;
  values: Record<string, number | null>;
};
export type Series = { key: string; label: string; color: string };

const sum = (v: (number | null)[]) => {
  const known = v.filter((x) => x !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

function trend(
  h: History,
  f: Filters,
  keys: string[],
  value: (key: string, at: HistoryPoint[]) => number | null,
): TrendPoint[] {
  const names = new Set(activeFacilities(f).map((x) => x.name));
  const by = new Map<number, HistoryPoint[]>();
  for (const p of h.points) if (names.has(p.fac)) by.set(ms(p.t), [...(by.get(ms(p.t)) ?? []), p]);
  const times = bucketTimes(h);
  return times.map((t, i) => {
    const at = by.get(ms(t)) ?? [];
    const values = Object.fromEntries(keys.map((k) => [k, at.length ? value(k, at) : null]));
    return {
      t,
      axis: axisLabel(t, h.step, i, times.length),
      label: bucketLabel(t, h.step, Math.max(0, ...at.map((p) => p.hrs))),
      total: sum(Object.values(values)),
      values,
    };
  });
}

export const facilitySeries = (f: Filters): Series[] =>
  activeFacilities(f).map((x) => ({ key: x.key, label: x.name, color: x.color }));

/** One series per facility in the filter. */
export const byFacility = (h: History, f: Filters, get: Get) =>
  trend(
    h,
    f,
    activeFacilities(f).map((x) => x.key),
    (k, at) => {
      const p = at.find((x) => x.fac === FACILITIES.find((y) => y.key === k)!.name);
      return p ? get(p) : null;
    },
  );

/** One series per measure, added up over the facilities in the filter. */
export const byMeasure = (h: History, f: Filters, get: Record<string, Get>) =>
  trend(h, f, Object.keys(get), (k, at) => sum(at.map(get[k])));

/** A share in percent per bucket, over the facilities in the filter; null when there is nothing to divide by. */
export const shareTrend = (h: History, f: Filters, part: Get, whole: Get) =>
  trend(h, f, ["share"], (_, at) => {
    const w = sum(at.map(whole));
    return w ? (100 * (sum(at.map(part)) ?? 0)) / w : null;
  });

/* ---------- totals ---------- */
type Counted = {
  [K in keyof HistoryPoint]: HistoryPoint[K] extends number ? K : never;
}[keyof HistoryPoint];

export type FacilityHistory = FacilityInfo &
  Record<Exclude<Counted, "hrs">, number> & {
    /** averages over the hours with data */
    census: number;
    beds: number;
    overdue: number;
    /** at the last snapshot */
    ar_open: number;
    alerts_open: number;
  };

const COUNTS = [
  "adm",
  "recall",
  "dis",
  "los_sum",
  "inv",
  "billed",
  "collected",
  "r69",
  "med",
  "lab",
  "rad",
  "critical",
  "alerts",
] as const;

/** Every facility over the whole span. A bucket weighs as many hours as it holds, so a short one does not skew. */
export function facilityHistory(h: History): FacilityHistory[] {
  return FACILITIES.map((x) => {
    const mine = h.points.filter((p) => p.fac === x.name);
    const mean = (k: "census" | "beds" | "overdue") => {
      const known = mine.filter((p) => p[k] !== null);
      const hrs = total(known, (p) => p.hrs);
      return hrs ? total(known, (p) => p[k]! * p.hrs) / hrs : 0;
    };
    const last = mine.reduce<HistoryPoint | undefined>(
      (a, p) => (!a || ms(p.t) > ms(a.t) ? p : a),
      undefined,
    );
    const counts = Object.fromEntries(COUNTS.map((k) => [k, total(mine, (p) => p[k])])) as Record<
      (typeof COUNTS)[number],
      number
    >;
    return {
      ...x,
      ...counts,
      census: mean("census"),
      beds: mean("beds"),
      overdue: mean("overdue"),
      ar_open: last?.ar_open ?? 0,
      alerts_open: last?.alerts_open ?? 0,
    };
  });
}

/** Percent change on the same number of days before; null unless both periods are complete. */
export function historyDelta(h: History, f: Filters, k: PriorMetric): number | null {
  const names = new Set(activeFacilities(f).map((x) => x.name));
  const prior = h.prior.filter((p) => names.has(p.fac));
  if (!isComplete(h) || prior.length < names.size || prior.some((p) => p.hrs < h.days * 24))
    return null;
  const before = total(prior, (p) => p[k]);
  const now = total(
    h.points.filter((p) => names.has(p.fac)),
    (p) => p[k],
  );
  return before > 0 ? Math.round((100 * (now - before)) / before) : null;
}

/* ---------- daily dimensions ---------- */
const dimRows = (d: DimHistory, f: Filters, dim: Dimension) => {
  const names = new Set(activeFacilities(f).map((x) => x.name));
  return d.rows.filter((r) => r.dim === dim && names.has(r.fac));
};
export const dimBars = (d: DimHistory, f: Filters, dim: Dimension, metric: string): Bar[] =>
  tally(
    dimRows(d, f, dim),
    (r) => r.key,
    (r) => r.m[metric] ?? 0,
  );
/** One metric over another per key. Keys with fewer than `min` of the divisor are left out. */
export function dimRatio(
  d: DimHistory,
  f: Filters,
  dim: Dimension,
  part: string,
  per: string,
  min = 5,
): Bar[] {
  const parts = new Map(dimBars(d, f, dim, part).map((b) => [b.key, b.value]));
  return dimBars(d, f, dim, per)
    .filter((b) => b.key !== NOT_RECORDED && b.value >= min)
    .map((b) => ({ key: b.key, value: (parts.get(b.key) ?? 0) / b.value }))
    .sort((a, b) => b.value - a.value);
}
