/** Results laid out by time: which columns there are, what a flag reads in a narrow cell, the order of tests. Pure. */
import type { Analyte, ResultFlag, ResultPoint } from "./results";
import type { VitalFlag } from "@/lib/vitals";

/** H and L, doubled when critical, as a laboratory prints them. */
export const GRID_FLAG: Record<ResultFlag | VitalFlag, string> = {
  low: "L",
  high: "H",
  "critical-low": "LL",
  "critical-high": "HH",
  critical: "critical",
  abnormal: "abnormal",
  normal: "",
};
/** The same in full, for a screen reader. */
export const FLAG_WORDS: Record<ResultFlag | VitalFlag, string> = {
  low: "low",
  high: "high",
  "critical-low": "critical low",
  "critical-high": "critical high",
  critical: "critical",
  abnormal: "abnormal",
  normal: "",
};

/** Results of one collection are released a few minutes apart and still belong in one column. */
const SAME_COLLECTION_MS = 10 * 60_000;

export interface ResultColumn {
  /** Newest and oldest release in the column; null for results without a time. */
  to: number | null;
  from: number | null;
  cells: Map<string, ResultPoint>;
}

/**
 * One column per collection, newest first. A test never has two values in a column, so none is hidden: the second one
 * starts another column. Results without a time come last.
 */
export function resultColumns(analytes: Analyte[]): ResultColumn[] {
  const all = analytes
    .flatMap((a) => a.points.map((point) => ({ key: a.key, point, t: Date.parse(point.at ?? "") })))
    .sort(
      (a, b) => (Number.isNaN(b.t) ? -Infinity : b.t) - (Number.isNaN(a.t) ? -Infinity : a.t) || 0,
    );
  const out: ResultColumn[] = [];
  for (const { key, point, t } of all) {
    const at = Number.isNaN(t) ? null : t;
    const last = out[out.length - 1];
    const fits =
      last &&
      !last.cells.has(key) &&
      (at === null ? last.to === null : last.to !== null && last.to - at <= SAME_COLLECTION_MS);
    if (fits) {
      last.cells.set(key, point);
      last.from = at;
    } else out.push({ to: at, from: at, cells: new Map([[key, point]]) });
  }
  return out;
}

/** The order clinicians write them in; anything else follows by name. */
const READING_ORDER = [
  /\bwbc\b|white blood/i,
  /h(a)?emoglobin(?! a1c)|\bhgb\b/i,
  /hematocrit|\bhct\b/i,
  /platelet/i,
  /sodium/i,
  /potassium/i,
  /chloride/i,
  /bicarbonate|\bco2\b/i,
  /\bbun\b|urea/i,
  /creatinine/i,
  /egfr/i,
  /glucose/i,
  /calcium/i,
  /magnesium/i,
  /phosph/i,
];
const rank = (name: string) => {
  const i = READING_ORDER.findIndex((re) => re.test(name));
  return i < 0 ? READING_ORDER.length : i;
};
export const byReadingOrder = (a: { name: string }, b: { name: string }) =>
  rank(a.name) - rank(b.name) || a.name.localeCompare(b.name);
