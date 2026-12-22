/**
 * Clinical, financial and audit timestamps are shown in UTC and say so, so every screen shows the same clock time for
 * the same event whatever the viewer's own time zone is.
 */

type TimeInput = string | number | Date | null | undefined;

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const pad = (n: number) => String(n).padStart(2, "0");

function toDate(value: TimeInput): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

type Options = { seconds?: boolean; empty?: string };

/** "Dec 22, 2026" (the UTC calendar day). */
export function formatDateUtc(value: TimeInput, empty = "—"): string {
  const d = toDate(value);
  return d ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}` : empty;
}

/** "14:05 UTC", or "14:05:09 UTC" with `seconds`. */
export function formatTimeUtc(value: TimeInput, { seconds, empty = "—" }: Options = {}): string {
  const d = toDate(value);
  if (!d) return empty;
  const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  return `${hm}${seconds ? `:${pad(d.getUTCSeconds())}` : ""} UTC`;
}

/** "Dec 22, 2026 14:05 UTC", or with seconds. */
export function formatDateTimeUtc(value: TimeInput, options: Options = {}): string {
  const d = toDate(value);
  return d ? `${formatDateUtc(d)} ${formatTimeUtc(d, options)}` : (options.empty ?? "—");
}
