/** "Today" everywhere in the app: the UTC day, because every time on its screens is shown in UTC. Pure. */

const DAY_MS = 86_400_000;

/** "2026-12-22", or "" for a missing or unreadable time. */
export function utcDay(v: string | Date | null | undefined): string {
  if (!v) return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

export const isToday = (iso: string | null | undefined, now: Date): boolean =>
  utcDay(iso) !== "" && utcDay(iso) === utcDay(now);

/** The first moment of the day and of the next one, for a query: `gte(start)` and `lt(end)`. */
export function utcDayRange(at: Date): { start: string; end: string } {
  const start = Date.parse(`${utcDay(at)}T00:00:00.000Z`);
  return { start: new Date(start).toISOString(), end: new Date(start + DAY_MS).toISOString() };
}
