/**
 * Who can be signed in. The pages of the ancillary services belong together in the navigation, but the people do not:
 * a pharmacist, a laboratory technician and a radiologist are three sign-ins, each with their own home page. Opening
 * another department's page never changes who is signed in.
 */
import type { StaffRole } from "@/lib/facility-context";
import {
  ROLES,
  moduleById,
  roleConfig,
  roleForPath,
  roleHome,
  shellRoleFromStored,
  type NavModule,
  type RoleConfig,
  type ShellRole,
} from "./nav-config";

type AncillaryStaff = "PharmD" | "Lab" | "Rad";
export type SignInId = Exclude<ShellRole, "Ancillary"> | AncillaryStaff;

export interface SignIn {
  id: SignInId;
  label: string;
  /** Whose name is shown, at the active facility. */
  staff: StaffRole;
  /** The navigation this person works from. */
  role: RoleConfig;
  home: NavModule;
}

const ancillary = (id: AncillaryStaff, label: string, home: string): SignIn => ({
  id,
  label,
  staff: id,
  role: { ...roleConfig("Ancillary"), label, staff: id },
  home: moduleById(home)!,
});

export const SIGN_INS: SignIn[] = ROLES.flatMap((role): SignIn[] =>
  role.role === "Ancillary"
    ? [
        ancillary("PharmD", "Clinical Pharmacist", "pharmacy"),
        ancillary("Lab", "Laboratory Technician", "lab"),
        ancillary("Rad", "Radiologist", "radiology"),
      ]
    : [{ id: role.role, label: role.label, staff: role.staff, role, home: roleHome(role.role) }],
);

export const signInOf = (id: SignInId): SignIn => SIGN_INS.find((s) => s.id === id)!;

/** The sign-in behind `spehr.activeRole`. "Ancillary" was one sign-in once, and always named the pharmacist. */
export function signInFromStored(stored: string | null | undefined): SignInId | null {
  const exact = SIGN_INS.find((s) => s.id === stored)?.id;
  if (exact) return exact;
  const role = shellRoleFromStored(stored);
  return role === "Ancillary" ? "PharmD" : role;
}

/** Whose page this is, for a visitor who has not chosen a role. */
export function signInForPath(pathname: string): SignInId {
  const path = pathname.replace(/\/+$/, "") || "/";
  const own = SIGN_INS.find((s) => s.home.to === path && !s.home.tab);
  if (own) return own.id;
  const role = roleForPath(pathname);
  return role === "Ancillary" ? "PharmD" : role;
}
