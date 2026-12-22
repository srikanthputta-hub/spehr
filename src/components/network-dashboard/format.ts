/** Number and time formats of the dashboard. Times are always UTC. */
const grouped = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export const int = (n: number) => grouped.format(n);

export function usd(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 999_950) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 10_000) return `${sign}$${(a / 1e3).toFixed(1)}K`;
  return `${sign}$${int(a)}`;
}

/** Share as a whole percentage; "n/a" when there is nothing to divide by. */
export const pct = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((100 * part) / whole)}%` : "n/a";

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${int(n)} ${n === 1 ? one : many}`;

export function utcTime(t: string | number | Date): string {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(11, 16);
}

/** Clock time `h` hours before `asOf`, e.g. "16:33". The newest mark reads "now". */
export const hourMark = (asOf: string, h: number) =>
  h === 0 ? "now" : utcTime(new Date(asOf).getTime() - h * 3_600_000);

/** The rolling hour that ended `h` hours before `asOf`, e.g. "15:33 to 16:33 UTC". */
export const hourRange = (asOf: string, h: number) => {
  const end = new Date(asOf).getTime() - h * 3_600_000;
  return `${utcTime(end - 3_600_000)} to ${utcTime(end)} UTC`;
};

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** "2026-12-01" -> "1 Dec" */
export const dayLabel = (iso: string) =>
  `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
