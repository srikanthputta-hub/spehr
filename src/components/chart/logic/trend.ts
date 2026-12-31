/** The vital signs of the admission by the hour. Pure. */
import { vitalsTrend, type VitalKey, type VitalsPatient, type VitalsReading } from "@/lib/vitals";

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
