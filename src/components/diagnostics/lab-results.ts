/** What the laboratory queue reads out of an order: its result by component, and the earlier values of the same test. */
import {
  isCriticalFlag,
  parseRange,
  parseResult,
  RESULT_FLAG_TEXT,
  type ParsedResult,
} from "@/components/chart/logic/results";
import { lookupLabLoinc, sameLabLoinc } from "@/lib/lab-loinc-map";
import type { LabEntry, LabValue } from "@/lib/lab-samples";

export interface LabOrderRow {
  id: string;
  patient_mrn: string;
  patient_name: string | null;
  requested_by: string | null;
  facility_name: string | null;
  test_type: string;
  loinc_code?: string | null;
  loinc_display?: string | null;
  clinical_condition: string | null;
  status: string | null;
  priority?: string | null;
  specimen?: string | null;
  /** A list of components, or `{ flag }` alone when the result came from another system. */
  results_data: unknown;
  result_value: string | null;
  created_at: string | null;
  collected_at: string | null;
  resulted_at: string | null;
}

export type StoredResult = Pick<LabOrderRow, "test_type" | "results_data" | "result_value">;

export interface LabComponent extends ParsedResult {
  name: string;
}

/** The result of an order, one line per component; empty when it holds none. */
export function resultComponents(o: StoredResult, sex: string | null | undefined): LabComponent[] {
  const read = (name: string, text: string) => ({ name, ...parseResult(name, text, sex) });
  if (Array.isArray(o.results_data) && o.results_data.length > 0)
    return (o.results_data as Record<string, unknown>[]).map((r) => {
      const name = String(r.test ?? r.name ?? o.test_type);
      const ref = r.range ?? r.reference ?? r.referenceRange;
      return read(
        name,
        `${name}: ${r.value ?? ""} ${r.unit ?? ""}${r.flag ? ` [${r.flag}]` : ""}${ref ? ` (Reference ${ref})` : ""}`,
      );
    });
  const line = (o.result_value ?? "").split("\n")[0].trim();
  if (!line) return [];
  const parts = line.split(" | ");
  return parts.length > 1
    ? parts.map((p) => read(p.split(":")[0].trim(), p))
    : [read(o.test_type, line)];
}

export const hasCritical = (components: readonly LabComponent[]) =>
  components.some((c) => isCriticalFlag(c.flag));

export const componentText = (c: ParsedResult) =>
  [c.text, c.unit, c.flag && RESULT_FLAG_TEXT[c.flag]].filter(Boolean).join(" ");

/** One line for the list: a single result in full; of a panel the flagged components, and how many others there are. */
export function resultLine(components: readonly LabComponent[]): string {
  if (components.length === 0) return "No result recorded";
  if (components.length === 1) return componentText(components[0]);
  const flagged = components.filter((c) => c.flag);
  if (flagged.length === 0) return `${components.length} values, none flagged`;
  const rest = components.length - flagged.length;
  return [...flagged.map((c) => `${c.name} ${componentText(c)}`), rest > 0 && `${rest} not flagged`]
    .filter(Boolean)
    .join("; ");
}

export type EarlierResult = StoredResult & {
  id: string;
  resulted_at: string | null;
  created_at: string | null;
};

const releasedAt = (r: EarlierResult) => r.resulted_at ?? r.created_at;

function sameTest(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const [x, y] = [lookupLabLoinc(a), lookupLabLoinc(b)];
  return !!x && !!y && sameLabLoinc(x.code, y.code);
}

/** The value of a component before this order, whether it was measured alone or in a panel; null when there is none. */
export function previousValue(
  component: string,
  order: Pick<LabOrderRow, "id" | "resulted_at">,
  earlier: readonly EarlierResult[],
  sex: string | null | undefined,
): (LabComponent & { at: string | null }) | null {
  const time = (r: EarlierResult) => Date.parse(releasedAt(r) ?? "") || 0;
  const before = order.resulted_at ? Date.parse(order.resulted_at) : Infinity;
  for (const r of [...earlier].sort((a, b) => time(b) - time(a))) {
    if (r.id === order.id || time(r) >= before) continue;
    const hit = resultComponents(r, sex).find((c) => sameTest(c.name, component));
    if (hit) return { ...hit, at: releasedAt(r) };
  }
  return null;
}

const PLAIN = /^[<>]?\s*\d+(?:\.\d+)?$/;

/**
 * An entered line with its flag. The range decides H, L or normal; only a person calls a value critical. A value that is
 * not a number, or has no range to compare with, gets no flag, and without one it cannot be released.
 */
export function enterValue(line: LabEntry, value: string, critical: boolean): LabEntry {
  const range = parseRange(line.range);
  let flag: LabValue["flag"] | null = null;
  if (PLAIN.test(value.trim()) && range) {
    const n = Number(value.replace(/[^\d.]/g, ""));
    if (critical) flag = "CRITICAL";
    else if (range.lo !== null && n < range.lo) flag = "L";
    else flag = range.hi !== null && n > range.hi ? "H" : "NORMAL";
  }
  return { ...line, value, flag };
}
