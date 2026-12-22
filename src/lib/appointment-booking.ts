/** Rules of the Book Appointment dialog: status names, visit length and the patient search term. */

export const APPT_STATUS_LABELS = {
  proposed: "Requested",
  waitlist: "Waitlisted",
  pending: "Awaiting confirmation",
  booked: "Booked",
  arrived: "Arrived",
  "checked-in": "Checked in",
  fulfilled: "Completed",
  cancelled: "Cancelled",
  noshow: "No-show",
} as const;

export const APPT_STATUSES = Object.keys(APPT_STATUS_LABELS) as Array<
  keyof typeof APPT_STATUS_LABELS
>;

/** The words shown for a FHIR Appointment.status code; an unknown code is shown with its first letter raised. */
export function appointmentStatusLabel(status: string | null | undefined): string {
  const s = String(status ?? "").trim();
  if (!s) return "Unknown";
  return (
    (APPT_STATUS_LABELS as Record<string, string>)[s] ?? s.charAt(0).toUpperCase() + s.slice(1)
  );
}

export const APPT_DURATIONS = [15, 30, 45, 60, 90, 120] as const;
export const DEFAULT_APPT_MINUTES = 30;

/** A Date as the value of a `datetime-local` input (the viewer's own clock). */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The end of a visit that starts at `start` (a `datetime-local` value); "" when the start is not a date. */
export function endFromDuration(start: string, minutes: number): string {
  const d = new Date(start);
  if (!start || Number.isNaN(d.getTime())) return "";
  return toLocalInput(new Date(d.getTime() + minutes * 60_000));
}

/** The next quarter hour, so a new booking does not start in the past. */
export function nextQuarterHour(now: Date): Date {
  const step = 15 * 60_000;
  return new Date(Math.ceil(now.getTime() / step) * step);
}

/**
 * The PostgREST `or` filter for a name or MRN search, or null when there is too little to search for. Every word must
 * match the first name, last name, full name or MRN. Characters with a meaning in a filter are dropped.
 */
export function patientSearchFilters(query: string): string[] | null {
  const words = query
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4);
  if (words.join("").length < 2) return null;
  return words.map((w) =>
    ["name", "first_name", "last_name", "mrn"].map((c) => `${c}.ilike.%${w}%`).join(","),
  );
}
