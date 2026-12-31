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
