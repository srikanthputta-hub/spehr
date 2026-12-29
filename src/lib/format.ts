/**
 * The one place the app turns dates, times and money into text.
 *
 * Dates read "22 Dec 2026" (a month name cannot be mistaken for a day), times are 24-hour and always carry their zone
 * ("14:05 UTC"), and money reads "$1,296.75". Clinical and billing screens show UTC, so two people looking at the same
 * record see the same time. A screen whose inputs are in the viewer's own zone (appointment booking) passes
 * `zone: "local"`, and the label then names that zone.
 *
 * Missing or unreadable input gives "—", never "Invalid Date".
 */

export type DateInput = string | number | Date | null | undefined;

export interface FormatOptions {
  /** "utc" (default) or the viewer's own zone, labelled as such. */
  zone?: "utc" | "local";
  /** Include seconds in a time. */
  seconds?: boolean;
  /** What a missing or unreadable value reads; "—" unless said otherwise. */
  empty?: string;
}

export const NO_VALUE = "—";

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const pad = (n: number) => String(n).padStart(2, "0");

function toDate(v: DateInput): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Short name of the viewer's zone at that moment, e.g. "GMT+1" or "EST". */
function localZoneName(d: Date): string {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" })
      .formatToParts(d)
      .find((p) => p.type === "timeZoneName");
    return part?.value ?? "local";
  } catch {
    return "local";
  }
}

/** "22 Dec 2026". A date-only string ("1959-03-14") is never shifted by a time zone. */
export function formatDate(v: DateInput, opts: FormatOptions = {}): string {
  const d = toDate(v);
  if (!d) return opts.empty ?? NO_VALUE;
  const dateOnly = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  return opts.zone === "local" && !dateOnly
    ? `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
    : `${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "14:05 UTC", or "14:05:09 UTC" with `seconds`. */
export function formatTime(v: DateInput, opts: FormatOptions = {}): string {
  const d = toDate(v);
  if (!d) return opts.empty ?? NO_VALUE;
  const local = opts.zone === "local";
  const parts = local
    ? [d.getHours(), d.getMinutes(), d.getSeconds()]
    : [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()];
  const clock = parts
    .slice(0, opts.seconds ? 3 : 2)
    .map(pad)
    .join(":");
  return `${clock} ${local ? localZoneName(d) : "UTC"}`;
}

/** "22 Dec 2026, 14:05 UTC". */
export function formatDateTime(v: DateInput, opts: FormatOptions = {}): string {
  const d = toDate(v);
  return d ? `${formatDate(d, opts)}, ${formatTime(d, opts)}` : (opts.empty ?? NO_VALUE);
}

/**
 * The time in a table cell: "14:05" on the day of `now`, "21 Dec 14:05" before that, with the year when it differs.
 * No zone, because the clock in the application bar names it once; use formatTime anywhere that bar is not shown.
 */
export function formatCellTime(v: DateInput, now: DateInput = Date.now()): string {
  const d = toDate(v);
  const n = toDate(now);
  if (!d || !n) return NO_VALUE;
  const clock = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  const day = formatDate(d);
  if (day === formatDate(n)) return clock;
  return d.getUTCFullYear() === n.getUTCFullYear()
    ? `${day.slice(0, 6)} ${clock}`
    : `${day} ${clock}`;
}

/** Time since `from`, for a narrow column: "45 min", "6 h", "3 d". */
export function formatElapsed(from: DateInput, now: DateInput = Date.now()): string {
  const a = toDate(from);
  const b = toDate(now);
  if (!a || !b) return NO_VALUE;
  const min = Math.max(0, Math.floor((b.getTime() - a.getTime()) / 60_000));
  if (min < 60) return `${min} min`;
  return min < 48 * 60 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} d`;
}

/** "$1,296.75". Text from the database ("1068.90") is accepted; another currency keeps its own symbol. */
export function formatMoney(v: number | string | null | undefined, currency = "USD"): string {
  if (v === null || v === undefined || v === "") return NO_VALUE;
  const n = Number(v);
  if (!Number.isFinite(n)) return NO_VALUE;
  try {
    return n.toLocaleString("en-US", { style: "currency", currency: currency || "USD" });
  } catch {
    return `${currency} ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
}
