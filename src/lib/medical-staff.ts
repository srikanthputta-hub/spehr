/**
 * The medical staff of each facility (fictional people).
 *
 * The data lives in src/data/medical-staff.json, which is also the source of the staff_roster seed in
 * supabase/migrations/20261207140000_medical_staff.sql. Code that needs a name for an order, a note or a
 * booking list uses this module so every facility has its own physicians, and the same patient always
 * has the same attending of record.
 */
import data from "@/data/medical-staff.json";

export type StaffRole = "physician" | "radiologist" | "pathologist";

export type StaffMember = {
  facility: string;
  name: string;
  role: StaffRole;
  specialty: string;
  department: string;
  credentials: string;
  title: string;
  consultant: boolean;
  /** A consultant who also serves the other facilities of the network. */
  network: boolean;
  extension: string;
};

type RawRow = Omit<StaffMember, "facility" | "role"> & { role: string };

export const ALL_STAFF: StaffMember[] = Object.entries(data.facilities).flatMap(
  ([facility, rows]) =>
    (rows as RawRow[]).map((r) => ({ ...r, facility, role: r.role as StaffRole })),
);

/** Stable 32-bit FNV-1a hash, so a patient always maps to the same staff member. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function staffFor(facility: string | null | undefined): StaffMember[] {
  return ALL_STAFF.filter((s) => s.facility === facility);
}

/**
 * Physicians a patient at this facility can be booked with or referred to: the facility's own physicians
 * (attendings and consultants) plus consultants from other facilities that serve the whole network.
 */
export function physiciansFor(facility: string | null | undefined): StaffMember[] {
  return ALL_STAFF.filter(
    (s) => s.role === "physician" && (s.facility === facility || (s.consultant && s.network)),
  );
}

/** Radiologists of the facility; the whole network's when the facility has none. */
export function radiologistsFor(facility: string | null | undefined): StaffMember[] {
  const own = staffFor(facility).filter((s) => s.role === "radiologist");
  return own.length > 0 ? own : ALL_STAFF.filter((s) => s.role === "radiologist");
}

/**
 * The attending of record for a patient: a non-consultant physician of the facility, chosen from the
 * patient's MRN so it never changes. When `department` matches some of them (a cardiology patient at the
 * cardiology facility) the choice is made among those.
 */
export function attendingFor(
  facility: string | null | undefined,
  seed: string,
  department?: string | null,
): StaffMember {
  const own = staffFor(facility).filter((s) => s.role === "physician" && !s.consultant);
  const pool =
    own.length > 0 ? own : ALL_STAFF.filter((s) => s.role === "physician" && !s.consultant);
  const matched = department ? pool.filter((s) => s.department === department) : [];
  const from = matched.length > 0 ? matched : pool;
  return from[hashString(`${seed}|attending`) % from.length];
}

/** The radiologist who reads a study, stable per order key. */
export function radiologistFor(facility: string | null | undefined, seed: string): StaffMember {
  const pool = radiologistsFor(facility);
  return pool[hashString(`${seed}|radiologist`) % pool.length];
}

/** A consultant of the given specialty, preferring the facility's own, then the network's. */
export function consultantFor(
  facility: string | null | undefined,
  specialty: string,
): StaffMember | null {
  const want = specialty.toLowerCase();
  const match = (s: StaffMember) =>
    s.role === "physician" && s.specialty.toLowerCase().includes(want);
  return (
    staffFor(facility).find(match) ??
    ALL_STAFF.find((s) => s.network && s.consultant && match(s)) ??
    null
  );
}
