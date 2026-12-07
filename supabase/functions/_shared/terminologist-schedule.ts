/**
 * When the Auto Terminologist sweep runs: 06:00 and 18:00 Irish time.
 *
 * pg_cron runs in UTC and Ireland moves between GMT and IST, so the cron fires at both 05:00/06:00 and 17:00/18:00 UTC
 * and the edge function lets through only the one that is 06:00 or 18:00 in Dublin. A manual invocation (no
 * `scheduled` flag) always runs.
 */

export const SWEEP_TIME_ZONE = "Europe/Dublin";
export const SWEEP_HOURS = [6, 18] as const;

/** The hour (0-23) in Irish time at the given instant. */
export function irishHour(at: Date): number {
  const h = new Intl.DateTimeFormat("en-GB", {
    timeZone: SWEEP_TIME_ZONE,
    hour: "2-digit",
    hourCycle: "h23",
  }).format(at);
  return Number(h);
}

export function isSweepSlot(at: Date): boolean {
  return (SWEEP_HOURS as readonly number[]).includes(irishHour(at));
}

/** A scheduled (cron) call runs only in its slot; anything else is a manual run and always proceeds. */
export function shouldRun(body: unknown, at: Date): boolean {
  const scheduled =
    !!body && typeof body === "object" && (body as { scheduled?: unknown }).scheduled === true;
  return !scheduled || isSweepSlot(at);
}
