/** Pure parts of ReportTable: how its cells sort, and which rows a filter keeps. */
import { cellText, type Cell, type TableData } from "./export";

export type Sort = { col: number; desc: boolean };

const BLANK = new Set(["", "n/a", "no data", "never"]);
const UNIT: Record<string, number> = { K: 1e3, M: 1e6 };

/** What a cell sorts by: the number it shows, the share of "15 of 17" in percent, else its text. null sorts last. */
export function sortValue(c: Cell | undefined, ranks?: string[]): number | string | null {
  if (c === undefined) return null;
  if (typeof c === "number") return c;
  if (typeof c === "object") return c.value;
  if (BLANK.has(c)) return null;
  if (c === "average") return 0; // no difference from it, on Facility compare
  const rank = ranks?.indexOf(c) ?? -1;
  if (rank >= 0) return rank;
  const num = (s: string) => Number(s.replace(/,/g, ""));
  const share = /^([\d,.]+) of ([\d,.]+)$/.exec(c);
  if (share) return num(share[2]) ? (100 * num(share[1])) / num(share[2]) : null;
  const n = /^([+\-−]?)\$?(\d[\d,]*\.?\d*) ?(%|K|M|h|pts)?$/.exec(c);
  return n ? (n[1] && n[1] !== "+" ? -1 : 1) * num(n[2]) * (UNIT[n[3]] ?? 1) : c;
}

/** A column of words, set left; numbers go right. */
export const isText = (cells: (Cell | undefined)[]) =>
  cells.some((c) => typeof sortValue(c) === "string");

/** Indexes of the rows to show, in order. */
export function arrange(
  t: TableData,
  o: { sort: Sort | null; query?: string; ranks?: string[]; sequence?: boolean },
): number[] {
  const q = o.query?.trim().toLowerCase();
  const rows = t.rows
    .map((_, i) => i)
    .filter((i) => !q || t.rows[i].some((c) => cellText(c).toLowerCase().includes(q)));
  const s = o.sort;
  if (!s || s.col >= t.head.length) return rows;
  if (o.sequence && s.col === 0) return s.desc ? rows.reverse() : rows;
  const key = new Map(rows.map((i) => [i, sortValue(t.rows[i][s.col], o.ranks)]));
  return rows.sort((i, j) => {
    const [a, b] = [key.get(i)!, key.get(j)!];
    if (a === null || b === null) return Number(a === null) - Number(b === null) || i - j;
    const d =
      typeof a === "number" && typeof b === "number"
        ? a - b
        : String(a).localeCompare(String(b), "en", { numeric: true });
    return (s.desc ? -d : d) || i - j;
  });
}
