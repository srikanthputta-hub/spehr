/** Who is on duty and who relieves them, per role, on the Site manager screen. Pure and stable across reloads. */
import { STAFF_BY_FACILITY, type Facility, type StaffRole } from "@/lib/facility-context";

// Roles mirror the system-wide ordering (RN → MD → PharmD → Lab → Admin → Finance)
// so the Active Unit Staffing & Shift Roster reflects the exact clinicians
// signed in for each role at each facility (canonical names come from
// STAFF_BY_FACILITY — same source of truth used by every board header).
export type RoleKey = StaffRole;
export const STAFF_ROLES: readonly RoleKey[] = [
  "RN",
  "MD",
  "PharmD",
  "Lab",
  "Admin",
  "Finance",
] as const;

const ROLE_SUFFIX: Record<RoleKey, string> = {
  RN: ", RN",
  MD: ", MD",
  PharmD: ", PharmD",
  Lab: ", CLT",
  Admin: ", Admin",
  Finance: ", CPA",
  Reception: "",
  Rad: ", MD",
};
// Deterministic per-facility name pool keeps each hospital's roster
// consistent across reloads (no random churn between renders).
const NAME_POOL: Array<[string, string]> = [
  ["Sarah", "Jenkins"],
  ["Marcus", "Patel"],
  ["Elena", "Rostova"],
  ["David", "Okafor"],
  ["Aisha", "Bauer"],
  ["Hiro", "Quintero"],
  ["Nadia", "Mendez"],
  ["Owen", "Sullivan"],
  ["Priya", "Reyes"],
  ["Felix", "Carter"],
  ["Grace", "Holloway"],
  ["Jonah", "Brennan"],
  ["Kira", "Tanaka"],
  ["Leon", "Ortiz"],
  ["Mira", "Singh"],
  ["Noor", "Adler"],
  ["Otis", "Bishop"],
  ["Rhea", "Costa"],
] as const as Array<[string, string]>;

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return h;
}

export function buildRoster(facility: string): Record<RoleKey, string[]> {
  // Slot 0 of every role is the canonical on-duty clinician for this facility
  // (pulled from STAFF_BY_FACILITY — the same record the rest of the system
  // uses on every board). Slots 1 & 2 are deterministically seeded relief
  // staff so Next Shift / Resting names are stable across reloads.
  const seed = hashString(facility || "default");
  const facilityStaff = STAFF_BY_FACILITY[facility as Facility];
  // A relief name that somebody at this facility already has would put one person on two shifts.
  const taken = Object.values(facilityStaff ?? {}).map((p) => p.name);
  const pool = NAME_POOL.filter(([f, l]) => !taken.some((n) => n.includes(`${f} ${l}`)));
  // Fisher–Yates with seeded LCG so the same facility always yields the
  // same shuffle (no rotation just from re-mounting the page).
  let s = seed || 1;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const out = {} as Record<RoleKey, string[]>;
  let idx = 0;
  for (const role of STAFF_ROLES) {
    const canonical = facilityStaff?.[role]?.name;
    const names: string[] = [];
    // Slot 0 = the real, system-synced staff member for this role/facility.
    names.push(
      canonical ??
        `${pool[idx % pool.length][0]} ${pool[idx % pool.length][1]}${ROLE_SUFFIX[role]}`,
    );
    // Slots 1 & 2 = relief pool for Next Shift / Resting.
    for (let k = 0; k < 2; k++) {
      const [f, l] = pool[idx++ % pool.length];
      names.push(`${f} ${l}${ROLE_SUFFIX[role]}`);
    }
    out[role] = names;
  }
  return out;
}
