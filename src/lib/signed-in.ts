import { useEffect, useState } from "react";
import { STAFF_BY_FACILITY, useFacility, type StaffRole } from "@/lib/facility-context";

const ROLE_KEY = "spehr.activeRole";
const STAFF_ROLES: StaffRole[] = [
  "RN",
  "MD",
  "PharmD",
  "Finance",
  "Admin",
  "Lab",
  "Reception",
  "Rad",
];

/** The person behind `spehr.activeRole`. The command center ("EHR") is worked by the site's administrator. */
export function staffRoleFromStored(stored: string | null | undefined): StaffRole | null {
  if (stored === "EHR") return "Admin";
  if (stored === "Ancillary") return "PharmD";
  return STAFF_ROLES.find((r) => r === stored) ?? null;
}

/** Who is signed in, for a signature. A visitor who opened a chart without choosing a role is the nurse. */
export function useSignedIn(): { name: string; role: string } {
  const { facility } = useFacility();
  const [role, setRole] = useState<StaffRole>("RN");
  useEffect(() => {
    try {
      setRole(staffRoleFromStored(window.localStorage.getItem(ROLE_KEY)) ?? "RN");
    } catch {
      /* storage blocked: the page's own role is used */
    }
  }, []);
  const staff = STAFF_BY_FACILITY[facility][role];
  return { name: staff.name, role: staff.roleLabel };
}
