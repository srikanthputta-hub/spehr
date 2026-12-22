import { FACILITIES, NOT_RECORDED, type FacilityInfo } from "./tokens";
import type { Filters } from "./store";

/* ---------- what the nd_* functions return ---------- */
type Dims = { fac: string; dept: string; payer: string };
export type FlowRow = Dims & {
  /** rolling hours before as_of; 0 is the last 60 minutes */
  h: number;
  adm?: number;
  recall?: number;
  dis?: number;
  inv?: number;
  billed?: number;
  r69?: number;
  los_sum?: number;
};
export type CensusRow = Dims & { hrs: number; n: number; late: number };
export type NowData = {
  as_of: string;
  /** the first alert on record: "24 hours" covers less while this is inside them */
  since?: { alert: string | null };
  beds: { fac: string; total: number; occupied: number; turnover: number }[];
  census: CensusRow[];
  ar: { fac: string; n: number; amt: number }[];
  alerts: { fac: string; open: number; raised_24h: number }[];
  booked_24h: { fac: string; n: number }[];
};
export type FlowCube = { as_of: string; rows: FlowRow[] };
/** n: newest first, one value per hour mark */
export type CensusSeries = { as_of: string; series: { fac: string; n: number[] }[] };
export type CompletedDays = { as_of: string; days: { day: string; n: number }[] };
export type PatientPage = {
  as_of: string;
  total: number;
  rows: {
    mrn: string;
    name: string;
    fac: string;
    room: string | null;
    dept: string;
    payer: string;
    hrs: number;
    late: boolean;
  }[];
};

/* ---------- filters ---------- */
type Dim = keyof Dims;
export type Measure = "adm" | "recall" | "dis" | "inv" | "billed" | "r69" | "los_sum";

export const activeFacilities = (f: Filters): FacilityInfo[] =>
  FACILITIES.filter((x) => !f.fac || f.fac.includes(x.key));

export const total = <T>(rows: T[], get: (r: T) => number | undefined): number =>
  rows.reduce((n, r) => n + (get(r) ?? 0), 0);
export const measure = (rows: FlowRow[], m: Measure) => total(rows, (r) => r[m]);

/** Rows matching the filters. `skip` leaves one dimension out, so the clicked chart keeps all its bars. */
export function applyFilters<T extends Dims>(rows: T[], f: Filters, skip?: Dim): T[] {
  const facs = new Set((skip === "fac" ? FACILITIES : activeFacilities(f)).map((x) => x.name));
  return rows.filter(
    (r) =>
      facs.has(r.fac) &&
      (skip === "dept" || !f.dept || r.dept === f.dept) &&
      (skip === "payer" || !f.payer || r.payer === f.payer),
  );
}
export const inWindow = (rows: FlowRow[], win: number) => rows.filter((r) => r.h < win);

/** Sum over the rows whose facility is in the filter; for sources that carry facility only. */
export const facilityTotal = <T extends { fac: string }>(
  rows: T[],
  f: Filters,
  get: (r: T) => number,
) => {
  const facs = new Set(activeFacilities(f).map((x) => x.name));
  return total(
    rows.filter((r) => facs.has(r.fac)),
    get,
  );
};

/* ---------- chart data ---------- */
export type Bar = { key: string; value: number };
/** Totals per department or payer, largest first, "Not recorded" always last. */
export function ranked(rows: FlowRow[], dim: "dept" | "payer", m: Measure): Bar[] {
  const by = new Map<string, number>();
  for (const r of rows) if (r[m]) by.set(r[dim], (by.get(r[dim]) ?? 0) + r[m]!);
  return [...by]
    .map(([key, value]) => ({ key, value }))
    .sort(
      (a, b) =>
        Number(a.key === NOT_RECORDED) - Number(b.key === NOT_RECORDED) ||
        b.value - a.value ||
        a.key.localeCompare(b.key),
    );
}

/** One value per hour of the window, OLDEST first (left to right on a time axis). */
export function hourly(rows: FlowRow[], win: number, m: Measure): number[] {
  const out = Array<number>(win).fill(0);
  for (const r of rows) if (r.h < win) out[win - 1 - r.h] += r[m] ?? 0;
  return out;
}

export type Delta = { pct: number; hours: number } | null;
/**
 * The last n hours against the n before (n = 12 for a 24-hour window, or the window itself). null when the earlier
 * half has under 10 records or the later one under 5: a percentage of so few would mislead.
 */
export function delta(rows: FlowRow[], win: number, m: Measure, per?: Measure): Delta {
  const hours = Math.min(win, 12);
  const count = per ?? (m === "billed" ? "dis" : m);
  const now = rows.filter((r) => r.h < hours);
  const before = rows.filter((r) => r.h >= hours && r.h < 2 * hours);
  if (measure(before, count) < 10 || measure(now, count) < 5) return null;
  const val = (x: FlowRow[]) => measure(x, m) / (per ? measure(x, per) : 1);
  const b = val(before);
  return b > 0 ? { pct: Math.round((100 * (val(now) - b)) / b), hours } : null;
}

export type CensusPoint = { h: number; total: number } & Record<string, number>;
/** Oldest first; one numeric field per facility key. */
export function censusPoints(s: CensusSeries, f: Filters): CensusPoint[] {
  const facs = activeFacilities(f);
  const by = new Map(s.series.map((x) => [x.fac, x.n]));
  const len = Math.max(0, ...s.series.map((x) => x.n.length));
  return Array.from({ length: len }, (_, i) => {
    const h = len - 1 - i;
    const p = { h, total: 0 } as CensusPoint;
    for (const x of facs) {
      p[x.key] = by.get(x.name)?.[h] ?? 0;
      p.total += p[x.key];
    }
    return p;
  });
}

/** Current patients by whole hours since admission, longest first, everything from `top` hours in one bucket. */
export function hoursInBed(rows: CensusRow[], f: Filters, top = 6) {
  const facs = activeFacilities(f);
  return Array.from({ length: top + 1 }, (_, i) => {
    const h = top - i;
    const at = rows.filter((r) => Math.min(top, r.hrs) === h);
    const p: Record<string, number | string> = {
      label: h === 0 ? "< 1h" : h === top ? `${h}h +` : `${h}h`,
      total: total(at, (r) => r.n),
    };
    for (const x of facs)
      p[x.key] = total(
        at.filter((r) => r.fac === x.name),
        (r) => r.n,
      );
    return p;
  });
}

export type FacilityStats = FacilityInfo & {
  beds: number;
  turnover: number;
  /** beds without an admitted patient, turnover included */
  free: number;
  census: number;
  late: number;
  occupancy: number;
  lateShare: number;
  admissions: number;
  discharges: number;
  avgStay: number | null;
  billed: number;
  invoices: number;
  r69: number;
};

/** Per facility, whole facility: department and payer filters do not apply. */
export function facilityStats(now: NowData, cube: FlowCube, win: number): FacilityStats[] {
  const rows = inWindow(cube.rows, win);
  return FACILITIES.map((x) => {
    const bed = now.beds.find((b) => b.fac === x.name);
    const cen = now.census.filter((r) => r.fac === x.name);
    const flow = rows.filter((r) => r.fac === x.name);
    const beds = bed?.total ?? 0;
    const census = total(cen, (r) => r.n);
    const late = total(cen, (r) => r.late);
    const discharges = measure(flow, "dis");
    return {
      ...x,
      beds,
      turnover: bed?.turnover ?? 0,
      free: Math.max(0, beds - census),
      census,
      late,
      occupancy: beds ? census / beds : 0,
      lateShare: census ? late / census : 0,
      admissions: measure(flow, "adm"),
      discharges,
      avgStay: discharges ? measure(flow, "los_sum") / discharges : null,
      billed: measure(flow, "billed"),
      invoices: measure(flow, "inv"),
      r69: measure(flow, "r69"),
    };
  });
}

/** Values the department and payer menus offer: everything in the data, plus the current choice. */
export function filterOptions(
  cube: FlowCube | undefined,
  now: NowData | undefined,
  dim: "dept" | "payer",
  current: string | null,
) {
  const s = new Set<string>([...(cube?.rows ?? []), ...(now?.census ?? [])].map((r) => r[dim]));
  if (current) s.add(current);
  return [...s].sort(
    (a, b) => Number(a === NOT_RECORDED) - Number(b === NOT_RECORDED) || a.localeCompare(b),
  );
}
