/** Where the appointments of a day go in a grid of quarter hours. Pure; every time is UTC, like the whole app. */

export const SLOT_MINUTES = 15;
const DAY_MINUTES = 24 * 60;

export interface DaySpan {
  start_time: string;
  end_time: string;
}

/** Minutes from midnight of `day` ("2026-12-21"), kept inside that day. */
export function minuteOfDay(iso: string, day: string): number {
  const at = (Date.parse(iso) - Date.parse(`${day}T00:00:00.000Z`)) / 60_000;
  return Math.min(DAY_MINUTES, Math.max(0, Number.isFinite(at) ? at : 0));
}

/** The time a slot of the grid starts, as an ISO text. */
export const slotTime = (day: string, minute: number): string =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) + minute * 60_000).toISOString();

/** The whole hours the grid shows: a clinic day, longer when something is booked outside it. */
export function dayHours(items: readonly DaySpan[], day: string): { from: number; to: number } {
  let from = 8 * 60;
  let to = 18 * 60;
  for (const i of items) {
    from = Math.min(from, minuteOfDay(i.start_time, day));
    to = Math.max(to, minuteOfDay(i.end_time, day));
  }
  return { from: Math.floor(from / 60) * 60, to: Math.ceil(to / 60) * 60 };
}

export interface Placed<T> {
  item: T;
  start: number;
  /** At least one slot after the start, so that every appointment can be seen and clicked. */
  end: number;
  /** Side by side with others at the same time: this one's place, and how many places there are. */
  lane: number;
  lanes: number;
}

/** One provider's day. Appointments at the same time stand side by side, so that none hides another. */
export function placeDay<T extends DaySpan>(items: readonly T[], day: string): Placed<T>[] {
  const all = items
    .map((item) => {
      const start = minuteOfDay(item.start_time, day);
      return {
        item,
        start,
        end: Math.max(start + SLOT_MINUTES, minuteOfDay(item.end_time, day)),
        lane: 0,
        lanes: 1,
      };
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);
  let group: Placed<T>[] = [];
  let groupEnd = -1;
  const close = () => {
    const lanes = Math.max(0, ...group.map((p) => p.lane)) + 1;
    for (const p of group) p.lanes = lanes;
    group = [];
  };
  for (const p of all) {
    if (p.start >= groupEnd) close();
    const taken = new Set(group.filter((g) => g.end > p.start).map((g) => g.lane));
    while (taken.has(p.lane)) p.lane++;
    group.push(p);
    groupEnd = Math.max(groupEnd, p.end);
  }
  close();
  return all;
}
