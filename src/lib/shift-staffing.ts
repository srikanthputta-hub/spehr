/** Figures of the Site manager screen: the counting window, the shift clock, patient load and pay rates. */

/** Finished encounters are purged after this long, so no count on the screen can look back further. */
export const DATA_WINDOW_HOURS = 36;

export const windowStart = (nowMs: number, hours = DATA_WINDOW_HOURS) =>
  new Date(nowMs - hours * 3_600_000).toISOString();

type Encounter = {
  status?: string | null;
  admission_time?: string | null;
  discharge_time?: string | null;
};

/** Admissions and discharges that happened inside the window, and everyone admitted now. */
export function encounterCounts(patients: readonly Encounter[], nowMs: number) {
  const from = Date.parse(windowStart(nowMs));
  const inWindow = (iso: string | null | undefined) => {
    const t = Date.parse(iso ?? "");
    return t >= from && t <= nowMs;
  };
  const is = (p: Encounter, s: string) => (p.status ?? "").toLowerCase() === s;
  return {
    admissions: patients.filter((p) => inWindow(p.admission_time)).length,
    admitted: patients.filter((p) => is(p, "admitted")).length,
    discharges: patients.filter((p) => is(p, "discharged") && inWindow(p.discharge_time)).length,
  };
}

/** "11h 35m" or "25m" (whole minutes, never "0h" for time that is left). */
export function formatShiftHours(hours: number): string {
  const minutes = Math.max(0, Math.floor(hours * 60 + 1e-6));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/**
 * What one clinician with a limit of `cap` patients carries of the census, how many clinicians the census needs, and
 * how many patients are beyond this one's limit.
 */
export function staffLoad(census: number, cap: number) {
  if (cap <= 0) return { assigned: 0, needed: 0, beyond: 0 };
  const assigned = Math.min(cap, census);
  return { assigned, needed: Math.ceil(census / cap), beyond: census - assigned };
}

/** hospital_staff.role for each roster role. */
const DIRECTORY_ROLE: Record<string, string> = {
  RN: "Registered Nurse",
  MD: "Attending Physician",
  PharmD: "Clinical Pharmacist",
  Lab: "Clinical Lab Tech",
  Admin: "System Administrator",
  Finance: "Corporate Finance & Accounts",
  Reception: "Admissions / Reception",
  Rad: "Radiologist",
};

export type DirectoryStaff = {
  name: string;
  role: string;
  facility_name: string | null;
  hourly_rate: number | null;
};

/**
 * The hourly rate from the staff directory (hospital_staff, what System Admin > Users shows): the person's own rate, or
 * for a relief name that is not in the directory the facility's rate for the role. Null when neither is on file.
 */
export function directoryRate(
  staff: readonly DirectoryStaff[],
  who: { name: string; role: string; facility: string },
): { rate: number; basis: "person" | "role" } | null {
  const here = staff.filter((s) => s.facility_name === who.facility && s.hourly_rate !== null);
  const person = here.find((s) => s.name === who.name);
  if (person) return { rate: Number(person.hourly_rate), basis: "person" };
  const role = here.find((s) => s.role === DIRECTORY_ROLE[who.role]);
  return role ? { rate: Number(role.hourly_rate), basis: "role" } : null;
}
