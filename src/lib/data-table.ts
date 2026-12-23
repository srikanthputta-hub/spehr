/** The parts of ui/data-table.tsx that are plain functions: sorting, filtering, CSV and the remembered layout. */

export type CellValue = string | number | null | undefined;
export type SortState = { column: string; direction: "asc" | "desc" } | null;
export type Density = "compact" | "comfortable";

export interface TablePrefs {
  density?: Density;
  hidden: string[];
  /** Column widths in pixels, once any column has been resized. */
  widths: Record<string, number>;
}

export const NO_PREFS: TablePrefs = { hidden: [], widths: {} };
export const MIN_COLUMN_WIDTH = 56;

const isBlank = (v: CellValue) => v === null || v === undefined || v === "";

/** Numbers by size, text by natural order ("Room 9" before "Room 10"), missing values always last. */
export function compareValues(a: CellValue, b: CellValue, direction: "asc" | "desc"): number {
  if (isBlank(a) || isBlank(b)) return Number(isBlank(a)) - Number(isBlank(b));
  const order =
    typeof a === "number" && typeof b === "number"
      ? a - b
      : String(a).localeCompare(String(b), "en", { numeric: true, sensitivity: "base" });
  return direction === "asc" ? order : -order;
}

/** A sorted copy; rows with equal values keep the order they came in. */
export function sortRows<T>(
  rows: T[],
  value: ((row: T) => CellValue) | undefined,
  direction: "asc" | "desc",
): T[] {
  if (!value) return rows;
  return rows
    .map((row) => ({ row, v: value(row) }))
    .sort((a, b) => compareValues(a.v, b.v, direction))
    .map(({ row }) => row);
}

/** Click order on a header: ascending, descending, then back to the order the data came in. */
export function nextSort(current: SortState, column: string): SortState {
  if (current?.column !== column) return { column, direction: "asc" };
  return current.direction === "asc" ? { column, direction: "desc" } : null;
}

/** Rows in which every word of the query appears somewhere, in any column. */
export function filterRows<T>(rows: T[], texts: ((row: T) => CellValue)[], query: string): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter((row) => {
    const text = texts
      .map((t) => t(row) ?? "")
      .join("\n")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** One CSV cell. Text that a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvCell(v: CellValue): string {
  if (isBlank(v)) return "";
  const text = typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: string[], rows: CellValue[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
}

export const prefsKey = (tableId: string) => `spehr.table.${tableId}`;

/** The remembered layout, keeping only what is well formed. */
export function parsePrefs(raw: string | null): TablePrefs {
  try {
    const p = JSON.parse(raw ?? "") as Partial<TablePrefs> | null;
    return {
      density: p?.density === "compact" || p?.density === "comfortable" ? p.density : undefined,
      hidden: Array.isArray(p?.hidden) ? p.hidden.filter((c) => typeof c === "string") : [],
      widths: Object.fromEntries(
        Object.entries(p?.widths ?? {}).filter(
          ([, w]) => typeof w === "number" && Number.isFinite(w) && w >= MIN_COLUMN_WIDTH,
        ),
      ),
    };
  } catch {
    return NO_PREFS;
  }
}
