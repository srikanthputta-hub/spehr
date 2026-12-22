import { createContext, isValidElement, type ReactNode } from "react";
import { usd } from "./format";

/** A figure shown rounded, e.g. $331.0K, with the number behind it. Tables show the text, CSV files get the number. */
export type Cell = string | number | { value: number; text: string };
export type TableData = { head: string[]; rows: Cell[][] };

/** Dollar amount for a table. Say "(USD)" in the column head: the file carries the plain number. */
export const money = (n: number): Cell => ({ value: Math.round(n * 100) / 100, text: usd(n) });
export const cellText = (c: Cell) => (typeof c === "object" ? c.text : String(c));

const signedNumber = /^[+-]?[$\d][\d.,]*[%KM]?$/;
function field(c: Cell): string {
  if (typeof c === "object") return String(c.value);
  if (typeof c === "number") return String(c);
  // A spreadsheet runs text that starts like a formula, and value set and department names are free text.
  const s = /^[=+\-@\t\r]/.test(c) && !signedNumber.test(c) ? `'${c}` : c;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** RFC 4180: CRLF line ends, quotes only where needed. */
export const toCsv = (t: TableData) =>
  [t.head, ...t.rows].map((r) => r.map(field).join(",") + "\r\n").join("");

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** What every file name of the current view carries: window, filters and the time of the data. */
export type ExportScope = { parts: string[]; asOf?: string };
export const ExportContext = createContext<ExportScope>({ parts: [] });

/** "network_census-by-facility_24h_memorial_20261221T2233Z.csv" */
export const csvFileName = (title: string, s: ExportScope) =>
  [
    "network",
    slug(title),
    ...s.parts.map(slug),
    s.asOf && `${s.asOf.slice(0, 16).replace(/[-:]/g, "")}Z`,
  ]
    .filter(Boolean)
    .join("_") + ".csv";

export function downloadCsv(name: string, table: TableData) {
  // The byte order mark tells Excel the file is UTF-8.
  const url = URL.createObjectURL(
    new Blob(["\uFEFF" + toCsv(table)], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The words a reader sees in a note, without decoration. Works for components that use no hooks. */
export function nodeText(n: ReactNode): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(nodeText).join("");
  if (!isValidElement<{ children?: ReactNode; "aria-hidden"?: unknown }>(n)) return "";
  if (n.props["aria-hidden"]) return "";
  if (typeof n.type === "function") return nodeText((n.type as (p: unknown) => ReactNode)(n.props));
  return nodeText(n.props.children);
}
