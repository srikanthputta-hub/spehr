/** What the Admissions Desk home shows for today. Pure; "today" is the UTC day, like every time on the page. */

export interface DeskPatient {
  mrn: string;
  name: string;
  status: string | null;
  admission_time: string | null;
  discharge_time: string | null;
}
export interface DeskAppointment {
  start_time: string;
  status: string;
}
export interface BedTally {
  total: number;
  available: number;
  occupied: number;
  /** Cleaning, disinfecting, being made up: not usable yet. */
  turnover: number;
}

const utcDay = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : "");

export const isToday = (iso: string | null, now: Date): boolean =>
  utcDay(iso) === now.toISOString().slice(0, 10);

export function bedTally(statuses: ReadonlyArray<string | null>): BedTally {
  const t: BedTally = { total: statuses.length, available: 0, occupied: 0, turnover: 0 };
  for (const raw of statuses) {
    const s = (raw ?? "").toLowerCase();
    if (s.startsWith("available")) t.available++;
    else if (s.startsWith("occupied")) t.occupied++;
    else t.turnover++;
  }
  return t;
}

export const admittedToday = <T extends DeskPatient>(rows: readonly T[], now: Date): T[] =>
  rows.filter((r) => isToday(r.admission_time, now));

export const dischargedToday = <T extends DeskPatient>(rows: readonly T[], now: Date): T[] =>
  rows.filter((r) => isToday(r.discharge_time, now));

const NOT_COMING = new Set(["cancelled", "noshow", "fulfilled"]);

/** Today's appointments still to be seen, earliest first. */
export const arrivalsToday = <T extends DeskAppointment>(rows: readonly T[], now: Date): T[] =>
  rows
    .filter((r) => isToday(r.start_time, now) && !NOT_COMING.has(r.status))
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
