/**
 * Lab results for review. A result is stored as text ("Potassium: 5.9 mmol/L [HIGH]  (Reference 3.5–5.1 mmol/L)", with
 * the full report on the lines after it); this reads the value, unit, flag and reference range out of it, puts each
 * test in its panel and collects its values over the admission. Text it cannot read is shown as it is, never guessed.
 */
import { lookupLabLoinc } from "@/lib/lab-loinc-map";
import { resultForSex } from "@/lib/sex-specific-labs";
import type { LabRow } from "../types";
import { byReadingOrder } from "./flowsheet";

export type ResultFlag =
  "critical-low" | "critical-high" | "critical" | "low" | "high" | "abnormal";

/** Text beside a value, so the meaning never depends on colour. */
export const RESULT_FLAG_TEXT: Record<ResultFlag, string> = {
  "critical-low": "CRITICAL L",
  "critical-high": "CRITICAL H",
  critical: "CRITICAL",
  low: "L",
  high: "H",
  abnormal: "ABNORMAL",
};

export const isCriticalFlag = (f: ResultFlag | null) => !!f && f.startsWith("critical");

export interface Range {
  lo: number | null;
  hi: number | null;
}

export interface ParsedResult {
  /** What was measured, as written ("5.9", "<0.01"); the whole first line when it holds no single value. */
  text: string;
  value: number | null;
  unit: string;
  flag: ResultFlag | null;
  /** Reference range as written, without its unit; "" when the report gives none. */
  ref: string;
  range: Range | null;
}

const NUM = String.raw`-?\d+(?:\.\d+)?`;

/** "3.5–5.1", "<0.04", ">90" as numbers; null when it is not a numeric range. */
export function parseRange(text: string): Range | null {
  const t = text.trim();
  const both = t.match(new RegExp(`^(${NUM})\\s*[–—-]\\s*(${NUM})`));
  if (both) return { lo: Number(both[1]), hi: Number(both[2]) };
  const one = t.match(new RegExp(`^([<>≤≥])=?\\s*(${NUM})`));
  if (!one) return null;
  return one[1] === "<" || one[1] === "≤"
    ? { lo: null, hi: Number(one[2]) }
    : { lo: Number(one[2]), hi: null };
}

function sideOf(value: number | null, range: Range | null): "low" | "high" | null {
  if (value === null || !range) return null;
  if (range.lo !== null && value < range.lo) return "low";
  if (range.hi !== null && value > range.hi) return "high";
  return null;
}

/** The laboratory's own critical call stands; otherwise a value outside its range is flagged whatever the text says. */
function flagOf(stated: string, side: "low" | "high" | null): ResultFlag | null {
  const s = stated.trim().toUpperCase();
  if (/^C(RIT|$)/.test(s)) {
    const way = side ?? (/LOW/.test(s) ? "low" : /HIGH/.test(s) ? "high" : null);
    return way ? `critical-${way}` : "critical";
  }
  if (side) return side;
  if (/^L(OW)?$/.test(s)) return "low";
  if (/^H(IGH)?$/.test(s)) return "high";
  return /^A(BN|$)/.test(s) ? "abnormal" : null;
}

export function parseResult(
  testType: string | null,
  raw: string | null,
  sex: string | null | undefined,
): ParsedResult {
  const line = (resultForSex(testType, raw, sex) ?? "").split("\n")[0].trim();
  const stated = line.match(/\[([A-Za-z][A-Za-z ]*)\]/)?.[1] ?? "";
  const refText = line.match(/\(\s*ref(?:erence)?\.?\s+([^)]*)\)/i)?.[1]?.trim() ?? "";
  const refNumbers = refText.match(
    new RegExp(`^(?:${NUM}\\s*[–—-]\\s*${NUM}|[<>≤≥]=?\\s*${NUM})`),
  )?.[0];
  const ref = refNumbers ?? refText;
  const range = parseRange(ref);

  const name = (testType ?? "").trim();
  let body = line;
  if (name && body.toLowerCase().startsWith(name.toLowerCase())) body = body.slice(name.length);
  else body = body.replace(/^[^:[(]*:/, "");
  body = body.replace(/^\s*:\s*/, "");
  const m = body.match(new RegExp(`^([<>≤≥]?\\s*${NUM})(?![\\d/–-])\\s*([^[(]*)`));
  if (!m)
    return {
      text: body || "No value",
      value: null,
      unit: "",
      flag: flagOf(stated, null),
      ref,
      range,
    };
  const value = Number(m[1].replace(/[^\d.-]/g, ""));
  const unit = m[2].trim().replace(/^—$/, "");
  return {
    text: m[1].replace(/\s+/g, ""),
    value,
    unit,
    flag: flagOf(stated, sideOf(value, range)),
    ref,
    range,
  };
}

/** Panels in the order they are read. The first pattern that matches a test's name takes it. */
const PANELS: [string, RegExp][] = [
  [
    "Urine and microbiology",
    /urin|culture|gram stain|\bpcr\b|influenza|covid|difficile|leukocyte esterase|synovial|csf/i,
  ],
  [
    "Endocrine and lipids",
    /a1c|\btsh\b|\bt[34]\b|cortisol|ketone|hydroxybutyrate|\bldl\b|\bhdl\b|cholesterol|triglycer|lipid/i,
  ],
  [
    "Blood gas and perfusion",
    /arterial|venous|\babg\b|\bp?a?co2 partial|\bpa?o2\b|\bpa?co2\b|^ph$|^hco3$|lact(ate|ic)(?!\s*dehyd)|\bsao2\b/i,
  ],
  [
    "Complete blood count",
    /\bcbc\b|\bwbc\b|white blood|h(a)?emoglobin|\bhgb\b|hematocrit|\bhct\b|platelet|neutrophil|\banc\b|lymphocyte/i,
  ],
  ["Coagulation", /\binr\b|\ba?ptt\b|\bpt\b|prothrombin|thromboplastin|dimer|fibrinogen|anti-?xa/i],
  ["Cardiac", /troponin|\bbnp\b|ck-?mb|creatine kinase|\bck\b|\bcpk\b/i],
  [
    "Toxicology and drug levels",
    /acetaminophen|salicylate|ethanol|digoxin|lithium|vancomycin|\blevel\b/i,
  ],
  [
    "Chemistry",
    /sodium|potassium|chloride|bicarbonate|\bco2\b|\bbun\b|urea|creatinine|egfr|glucose|calcium|magnesium|phosph(ate|orus)\b|osmolality|\bbmp\b|\bcmp\b|metabolic|uric/i,
  ],
  [
    "Liver and pancreas",
    /\balt\b|\bast\b|\balp\b|alkaline|bilirubin|albumin|protein, total|total protein|lipase|amylase|hepatic|liver/i,
  ],
  [
    "Inflammation",
    /reactive|\bcrp\b|procalcitonin|\besr\b|sedimentation|ferritin|dehydrogenase|\bldh\b/i,
  ],
];
export const OTHER_PANEL = "Other tests";
const PANEL_ORDER = [
  "Complete blood count",
  "Chemistry",
  "Blood gas and perfusion",
  "Cardiac",
  "Coagulation",
  "Inflammation",
  "Liver and pancreas",
  "Endocrine and lipids",
  "Toxicology and drug levels",
  "Urine and microbiology",
  OTHER_PANEL,
];

export function panelFor(testType: string | null): string {
  // "Alkaline phosphatase" is not a phosphate, and LDH is not a lactate: both are settled by the patterns above.
  return PANELS.find(([, re]) => re.test(testType ?? ""))?.[0] ?? OTHER_PANEL;
}

export interface ResultPoint extends ParsedResult {
  row: LabRow;
  at: string | null;
}

export interface Analyte {
  key: string;
  name: string;
  panel: string;
  /** Oldest first. */
  points: ResultPoint[];
  latest: ResultPoint;
  previous: ResultPoint | null;
  /** Latest minus the one before, when both are plain numbers. */
  change: number | null;
}

const time = (at: string | null) => {
  const t = at ? Date.parse(at) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

/** One test keeps one line whatever name it was ordered under, but never mixes units. */
function analyteKey(row: LabRow, unit: string): string {
  const name = (row.test_type ?? "").trim().toLowerCase();
  const u = unit.toLowerCase().replace(/^ratio$/, "");
  return `${lookupLabLoinc(name)?.code ?? name}|${u}`;
}

export function buildAnalytes(rows: LabRow[], sex: string | null | undefined): Analyte[] {
  const byKey = new Map<string, ResultPoint[]>();
  for (const row of rows) {
    const point = { ...parseResult(row.test_type, row.result_value, sex), row, at: row.created_at };
    const key = analyteKey(row, point.unit);
    byKey.set(key, [...(byKey.get(key) ?? []), point]);
  }
  return [...byKey].map(([key, list]) => {
    const points = list.sort((a, b) => time(a.at) - time(b.at));
    const latest = points[points.length - 1];
    const previous = points[points.length - 2] ?? null;
    const plain = (p: ResultPoint | null) => p?.value != null && !/[<>≤≥]/.test(p.text);
    return {
      key,
      name: latest.row.test_type ?? "Unnamed test",
      panel: panelFor(latest.row.test_type),
      points,
      latest,
      previous,
      change:
        plain(latest) && plain(previous)
          ? Number((latest.value! - previous!.value!).toPrecision(6))
          : null,
    };
  });
}

/** Panels in reading order, and the tests of each in the order they are written on rounds. */
export function groupByPanel(analytes: Analyte[]): { panel: string; analytes: Analyte[] }[] {
  return PANEL_ORDER.map((panel) => ({
    panel,
    analytes: analytes.filter((a) => a.panel === panel).sort(byReadingOrder),
  })).filter((g) => g.analytes.length > 0);
}

/** For the summary: critical first, then abnormal, then the rest, newest first in each. */
export function newAndCritical(analytes: Analyte[]): Analyte[] {
  const rank = (a: Analyte) => (isCriticalFlag(a.latest.flag) ? 0 : a.latest.flag ? 1 : 2);
  return [...analytes].sort(
    (a, b) =>
      rank(a) - rank(b) || time(b.latest.at) - time(a.latest.at) || a.name.localeCompare(b.name),
  );
}

const MICROBIOLOGY = /culture|urinalysis|urine wbc|gram stain|\bpcr\b|influenza|covid|difficile/i;
/** Cultures, urinalysis and similar tests, which are listed on their own as well. */
export const isMicrobiology = (l: Pick<LabRow, "test_type">) =>
  MICROBIOLOGY.test(l.test_type ?? "");
