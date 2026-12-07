/**
 * Facility specialties: each facility in the network serves one clinical stream.
 *
 * The data lives in src/data/facility-specialties.json, which is also the source of the database
 * migration (20261207120000_facility_specialties.sql) the ghost-admission generator reads. The
 * dashboards use this module so what they show is what the generator produces; a unit test keeps the
 * facility list, the migration and the routing of every template in step.
 */
import data from "@/data/facility-specialties.json";
import { routeDepartment } from "@/lib/chief-complaints";

export type SpecialtyKey =
  "ed_general" | "cardiology" | "oncology" | "pulm_critical" | "ortho_surgery";

export type FacilitySpecialty = {
  facility: string;
  key: SpecialtyKey;
  label: string;
  /** Fraction of the facility's admissions drawn from its own specialty; the rest are general cases. */
  ownShare: number;
};

export const SPECIALTY_LABELS: Record<string, string> = Object.fromEntries(
  data.specialties.map((s) => [s.key, s.label]),
);

/** Short stream names for tight places such as the header switcher. */
export const SPECIALTY_SHORT: Record<string, string> = Object.fromEntries(
  data.specialties.map((s) => [s.key, s.short]),
);

export const FACILITY_SPECIALTIES: FacilitySpecialty[] = [...data.facilities]
  .sort((a, b) => a.sort - b.sort)
  .map((f) => ({
    facility: f.facility,
    key: f.specialty as SpecialtyKey,
    label: SPECIALTY_LABELS[f.specialty] ?? f.specialty,
    ownShare: f.own_share,
  }));

export const FACILITY_NAMES: string[] = FACILITY_SPECIALTIES.map((f) => f.facility);

export function facilitySpecialty(facility: string | null | undefined): FacilitySpecialty | null {
  if (!facility) return null;
  return FACILITY_SPECIALTIES.find((f) => f.facility === facility) ?? null;
}

/** "Memorial Hospital · Emergency and general medicine", or just the name for an unknown facility. */
export function facilityOptionLabel(facility: string): string {
  const s = facilitySpecialty(facility);
  return s ? `${facility} · ${s.label}` : facility;
}

/** "Memorial Hospital · Emergency / General": the compact form for the header facility switcher. */
export function facilityShortLabel(facility: string): string {
  const s = facilitySpecialty(facility);
  return s ? `${facility} · ${SPECIALTY_SHORT[s.key] ?? s.label}` : facility;
}

export type DepartmentCount = { department: string; count: number };

/**
 * The department mix of a set of patients per facility, from each patient's chief complaint (the same
 * routing Auto Doc uses). Sorted by count, then name. Facilities with no patients are present and empty.
 */
export function caseMixByFacility(
  patients: Array<{ facility_name: string | null; chief_complaint: string | null }>,
): Map<string, DepartmentCount[]> {
  const counts = new Map<string, Map<string, number>>();
  for (const f of FACILITY_NAMES) counts.set(f, new Map());
  for (const p of patients) {
    const f = p.facility_name ?? "";
    if (!counts.has(f)) continue;
    const dept = routeDepartment(p.chief_complaint ?? "");
    const m = counts.get(f)!;
    m.set(dept, (m.get(dept) ?? 0) + 1);
  }
  const out = new Map<string, DepartmentCount[]>();
  for (const [f, m] of counts) {
    out.set(
      f,
      [...m.entries()]
        .map(([department, count]) => ({ department, count }))
        .sort((a, b) => b.count - a.count || a.department.localeCompare(b.department)),
    );
  }
  return out;
}
