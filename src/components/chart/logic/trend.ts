/** Trends: the vital signs of the admission as chart rows, and the geometry of a sparkline. Pure. */
import {
  VITAL_INFO,
  vitalFlag,
  vitalsTrend,
  type VitalFlag,
  type VitalKey,
  type VitalsPatient,
  type VitalsReading,
} from "@/lib/vitals";
import { parseRange, type Range } from "./results";

export const FLOWSHEET_VITALS: VitalKey[] = ["bp", "hr", "rr", "spo2", "temp"];

const HOUR = 3_600_000;
/** More hourly columns than this is unreadable, and the readings before it add nothing to a bedside view. */
export const MAX_TREND_HOURS = 72;

/** Whole hours from admission to `now`, at least 1, so a flowsheet covers the stay. */
export function stayHours(admission: string | null | undefined, now: number): number {
  const t = admission ? Date.parse(admission) : NaN;
  if (Number.isNaN(t)) return 24;
  return Math.min(MAX_TREND_HOURS, Math.max(1, Math.ceil((now - t) / HOUR)));
}

/**
 * Hourly readings for the last `hours` (never before admission). `latest` replaces the last one, so the flowsheet ends
 * on the reading every other view shows.
 */
export function vitalsSeries(
  p: VitalsPatient,
  now: number,
  hours: number,
  latest: VitalsReading | null,
): VitalsReading[] {
  const trend = vitalsTrend(p, now, Math.min(hours, stayHours(p.admission_time, now)));
  if (!latest) return trend;
  const before = trend.filter((r) => Date.parse(r.at) < Date.parse(latest.at));
  return [...before, latest];
}

/** Reference ranges as numbers, read from the text the chart shows so the two cannot differ. */
export function vitalRanges(k: VitalKey): Range[] {
  return VITAL_INFO[k].range.split("/").map((r) => parseRange(r)!);
}

export interface VitalPoint {
  t: number;
  value: number;
  /** Diastolic, for blood pressure only. */
  second?: number;
  /** The whole reading, as every other view flags it. */
  flag: VitalFlag | null;
  /** Blood pressure only: which of the two numbers is out of its range. */
  parts?: { value: "low" | "high" | null; second: "low" | "high" | null };
}

const side = (v: number, r: Range) =>
  r.lo !== null && v < r.lo ? "low" : r.hi !== null && v > r.hi ? "high" : null;

export function vitalPoints(series: VitalsReading[], k: VitalKey): VitalPoint[] {
  const ranges = vitalRanges(k);
  return series.map((r) => ({
    t: Date.parse(r.at),
    value: k === "bp" ? r.sys : k === "temp" ? r.tempF : r[k],
    ...(k === "bp"
      ? {
          second: r.dia,
          parts: { value: side(r.sys, ranges[0]), second: side(r.dia, ranges[1]) },
        }
      : {}),
    flag: vitalFlag(r, k),
  }));
}

/** Round axis marks that hold every value and the whole reference range. */
export function axisTicks(values: number[], ranges: (Range | null)[]): number[] {
  const all = [
    ...values,
    ...ranges.flatMap((r) => [r?.lo ?? null, r?.hi ?? null]).filter((v): v is number => v !== null),
  ];
  if (all.length === 0) return [0, 1];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const raw = (hi - lo || Math.abs(hi) || 1) / 4;
  const ten = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * ten).find((s) => s >= raw * 0.999)!;
  const first = Math.floor(lo / step + 1e-9);
  const last = Math.max(first + 1, Math.ceil(hi / step - 1e-9));
  return Array.from({ length: last - first + 1 }, (_, n) =>
    Number(((first + n) * step).toPrecision(8)),
  );
}

export function axisDomain(values: number[], ranges: (Range | null)[]): [number, number] {
  const ticks = axisTicks(values, ranges);
  return [ticks[0], ticks[ticks.length - 1]];
}

export interface SparkShape {
  points: { x: number; y: number }[];
  /** Reference band, top and bottom in the same units; null when there is no range. */
  band: { top: number; bottom: number } | null;
}

/** Points placed by time across `w`, by value up `h`; the band is where the reference range falls. */
export function sparkShape(
  data: { t: number; value: number }[],
  range: Range | null,
  w: number,
  h: number,
): SparkShape {
  const pad = 3;
  const [lo, hi] = axisDomain(
    data.map((d) => d.value),
    [range],
  );
  const t0 = data[0]?.t ?? 0;
  const span = (data[data.length - 1]?.t ?? 0) - t0;
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo)) * (h - 2 * pad);
  return {
    points: data.map((d) => ({
      x: span > 0 ? pad + ((d.t - t0) / span) * (w - 2 * pad) : w / 2,
      y: y(d.value),
    })),
    band: range
      ? { top: range.hi === null ? 0 : y(range.hi), bottom: range.lo === null ? h : y(range.lo) }
      : null,
  };
}

export type Direction = "rising" | "falling" | "steady" | null;

/** Last value against the first; a move under 3% of the value is steady. Null with fewer than two values. */
export function direction(values: number[]): Direction {
  if (values.length < 2) return null;
  const a = values[0];
  const b = values[values.length - 1];
  if (Math.abs(b - a) <= Math.abs(a) * 0.03) return "steady";
  return b > a ? "rising" : "falling";
}
