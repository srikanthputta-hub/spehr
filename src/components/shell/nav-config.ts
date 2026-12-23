import {
  Activity,
  BarChart3,
  BedDouble,
  BookMarked,
  Building2,
  CalendarClock,
  ClipboardCheck,
  ClipboardList,
  DoorOpen,
  FlaskConical,
  LayoutDashboard,
  ListChecks,
  Network,
  Pill,
  Receipt,
  Scan,
  ScrollText,
  Stethoscope,
  ToggleRight,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { StaffRole } from "@/lib/facility-context";
import { DICTIONARY_SUBTAB_IDS } from "@/lib/system-admin-search";

/** The seven roles of the demo role gateway. */
export type ShellRole = "Reception" | "RN" | "MD" | "Ancillary" | "Admin" | "Finance" | "EHR";

export interface NavModule {
  id: string;
  label: string;
  icon: LucideIcon;
  to: string;
  /** The `tab` search param that opens this section of the route. */
  tab?: string;
  /** The module above this one in the breadcrumbs. */
  parent?: string;
  /** A name that fits the phone's bottom bar. */
  short?: string;
  /** Its name as a parent in the breadcrumbs, when that differs from the label. */
  crumb?: string;
  /** Other words people search for. */
  keywords?: string;
}

/** Every page of the application, once. A new route is added here and to the roles that use it. */
export const MODULES: NavModule[] = [
  {
    id: "status-board",
    label: "Status board",
    icon: LayoutDashboard,
    to: "/nursing-board",
    keywords: "nursing floor overview census tracker",
  },
  {
    id: "tasks",
    label: "Task list",
    icon: ListChecks,
    to: "/tasks",
    parent: "status-board",
    keywords: "worklist medication administration due",
  },
  {
    id: "worklists",
    label: "Clinical worklists",
    short: "Worklists",
    icon: ClipboardCheck,
    to: "/worklists",
    keywords: "critical results read-back medication due pharmacy tasks shift handoff sbar",
  },
  {
    id: "physician",
    label: "Physician workspace",
    short: "Workspace",
    icon: Stethoscope,
    to: "/physician-board",
    keywords: "provider orders cpoe doctor",
  },
  {
    id: "admissions",
    label: "Admissions desk",
    short: "Desk",
    icon: DoorOpen,
    to: "/admissions-board",
    keywords: "reception registration front desk",
  },
  {
    id: "admit",
    label: "Admit patient",
    short: "Admit",
    icon: UserPlus,
    to: "/admissions-board",
    tab: "admit",
    parent: "admissions",
    keywords: "new admission register intake",
  },
  {
    id: "census",
    label: "Patient census",
    short: "Census",
    icon: Users,
    to: "/admissions-board",
    tab: "roster",
    parent: "admissions",
    keywords: "roster patients discharged",
  },
  {
    id: "scheduling",
    label: "Scheduling",
    icon: CalendarClock,
    to: "/admissions-board",
    tab: "scheduling",
    parent: "admissions",
    keywords: "appointments booking calendar",
  },
  {
    id: "beds",
    label: "Bed management",
    short: "Beds",
    icon: BedDouble,
    to: "/admissions-board",
    tab: "beds",
    parent: "admissions",
    keywords: "bed board rooms cleaning",
  },
  {
    id: "ancillary",
    label: "Ancillary services",
    short: "Services",
    icon: Activity,
    to: "/ancillary-services",
    keywords: "hub",
  },
  {
    id: "pharmacy",
    label: "Pharmacy queue",
    short: "Pharmacy",
    icon: Pill,
    to: "/pharmacy-queue",
    parent: "ancillary",
    keywords: "medication verification dispense drugs",
  },
  {
    id: "lab",
    label: "Laboratory",
    icon: FlaskConical,
    to: "/lab-board",
    parent: "ancillary",
    keywords: "specimens results tests",
  },
  {
    id: "radiology",
    label: "Radiology",
    icon: Scan,
    to: "/radiology-board",
    parent: "ancillary",
    keywords: "imaging ct mri x-ray reports",
  },
  {
    id: "site",
    label: "Site operations",
    short: "Site",
    icon: Building2,
    to: "/admin-dashboard",
    keywords: "manager admin transfers staffing throughput",
  },
  {
    id: "finance",
    label: "Finance & accounts",
    short: "Finance",
    icon: Receipt,
    to: "/finance-board",
    keywords: "billing invoices claims charges revenue",
  },
  {
    id: "analytics",
    label: "Network analytics",
    short: "Analytics",
    icon: BarChart3,
    to: "/analytics",
    keywords: "dashboard metrics population health",
  },
  {
    id: "controls",
    label: "Feature controls",
    short: "Controls",
    icon: ToggleRight,
    to: "/system-admin",
    crumb: "Command center",
    keywords: "command center system administration permissions automation settings",
  },
  {
    id: "users",
    label: "Users",
    icon: Users,
    to: "/system-admin",
    tab: "users",
    parent: "controls",
    keywords: "staff accounts",
  },
  {
    id: "audit",
    label: "Audit log",
    icon: ScrollText,
    to: "/system-admin",
    tab: "audit",
    parent: "controls",
    keywords: "history events",
  },
  {
    id: "admin-analytics",
    label: "Admin analytics",
    icon: BarChart3,
    to: "/system-admin",
    tab: "analytics",
    parent: "controls",
    keywords: "command center network dashboard",
  },
  {
    id: "dictionary",
    label: "Medical dictionary",
    icon: BookMarked,
    to: "/system-admin",
    tab: "dictionary",
    parent: "controls",
    keywords: "terminology value sets snomed safety alerts auto terminologist",
  },
  {
    id: "fhir",
    label: "FHIR interoperability",
    icon: Network,
    to: "/system-admin",
    tab: "fhir_interop",
    parent: "controls",
    keywords: "hl7 sync exchange",
  },
];

/** Internal page that is not part of the clinical application: found by search, never in the rail. */
export const OFFICE_MODULE: NavModule = {
  id: "office",
  label: "Agent office",
  icon: ClipboardList,
  to: "/office",
  keywords: "activity monitor internal",
};

export interface RoleConfig {
  role: ShellRole;
  label: string;
  /** Whose name is shown as signed in; the system administrator signs as the site's Admin. */
  staff: StaffRole;
  /** The page a role starts on: the first of its modules. */
  modules: string[];
}

export const ROLES: RoleConfig[] = [
  {
    role: "Reception",
    label: "Admissions / Reception",
    staff: "Reception",
    modules: ["admissions", "admit", "census", "scheduling", "beds"],
  },
  {
    role: "RN",
    label: "Registered Nurse",
    staff: "RN",
    modules: ["status-board", "worklists", "tasks", "beds", "census", "pharmacy", "lab"],
  },
  {
    role: "MD",
    label: "Attending Physician",
    staff: "MD",
    modules: ["physician", "status-board", "worklists", "lab", "radiology", "pharmacy"],
  },
  {
    role: "Ancillary",
    label: "Clinical Ancillary Services",
    staff: "PharmD",
    modules: ["ancillary", "pharmacy", "lab", "radiology", "worklists"],
  },
  {
    role: "Admin",
    label: "Clinical Site Manager",
    staff: "Admin",
    modules: ["site", "status-board", "beds", "census", "analytics", "finance"],
  },
  {
    role: "Finance",
    label: "Corporate Finance & Accounts",
    staff: "Finance",
    modules: ["finance", "census", "analytics"],
  },
  {
    role: "EHR",
    label: "System Administration",
    staff: "Admin",
    modules: ["controls", "users", "audit", "admin-analytics", "dictionary", "fhir"],
  },
];

const BY_ID = new Map([...MODULES, OFFICE_MODULE].map((m) => [m.id, m]));

export const moduleById = (id: string): NavModule | undefined => BY_ID.get(id);
export const roleConfig = (role: ShellRole): RoleConfig => ROLES.find((r) => r.role === role)!;

/**
 * A role's own modules, in order, and every other one, so no page is out of reach. The open page always counts as one
 * of its own, so the rail shows where you are.
 */
export function railModules(
  role: ShellRole,
  open?: NavModule | null,
): { own: NavModule[]; other: NavModule[] } {
  const ids = [...new Set([...roleConfig(role).modules, ...(open ? [open.id] : [])])];
  return {
    own: ids.map((id) => BY_ID.get(id)!),
    other: MODULES.filter((m) => !ids.includes(m.id)),
  };
}

export const roleHome = (role: ShellRole): NavModule => railModules(role).own[0];

/** The role in `spehr.activeRole`: the gateway's own codes plus the staff codes the boards use. */
export function shellRoleFromStored(stored: string | null | undefined): ShellRole | null {
  if (!stored) return null;
  if (["PharmD", "Lab", "Rad", "Ancillary"].includes(stored)) return "Ancillary";
  return ROLES.find((r) => r.role === stored)?.role ?? null;
}

const trim = (pathname: string) => pathname.replace(/\/+$/, "") || "/";

/** The module on screen, or null on the gateway, a chart or an unknown address. */
export function activeModule(pathname: string, search: { tab?: unknown } = {}): NavModule | null {
  const path = trim(pathname);
  const here = [...MODULES, OFFICE_MODULE].filter((m) => m.to === path);
  return here.find((m) => m.tab && m.tab === search.tab) ?? here.find((m) => !m.tab) ?? null;
}

/** Who uses a page, for a visitor who has not chosen a role. */
export function roleForPath(pathname: string): ShellRole {
  const path = trim(pathname);
  return (
    ROLES.find((r) => roleHome(r.role).to === path)?.role ??
    ROLES.find((r) => r.modules.some((id) => BY_ID.get(id)!.to === path))?.role ??
    "RN"
  );
}

/** The MRN of an open chart. */
export function chartMrn(pathname: string): string | null {
  const m = /^\/patient\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

const SUBTAB_LABELS: Record<(typeof DICTIONARY_SUBTAB_IDS)[number], string> = {
  library: "Value Set Library",
  crossmap: "Cross-Map Studio",
  audits: "NLP Audit Logs",
  matrix: "Live Terminology Matrix",
  safety: "Safety Alerts",
  autoterm: "Auto Terminologist",
  taxonomy: "Taxonomy Tree",
};

export interface Crumb {
  label: string;
  /** Absent on the page itself. */
  module?: NavModule;
}

/**
 * The trail above a deep page; empty on a top-level page, whose own header names it. `from` is the module a chart was
 * opened from.
 */
export function breadcrumbs(
  pathname: string,
  search: { tab?: unknown; subtab?: unknown; packet?: unknown },
  from: NavModule,
  patientName?: string | null,
): Crumb[] {
  const mrn = chartMrn(pathname);
  if (mrn) {
    return [
      ...trail(from).map((m) => ({ label: m.crumb ?? m.label, module: m })),
      { label: patientName ? `${patientName} · ${mrn}` : mrn },
    ];
  }
  const mod = activeModule(pathname, search);
  if (!mod) return [];
  const crumbs: Crumb[] = trail(mod).map((m) => ({ label: m.crumb ?? m.label, module: m }));
  const sub =
    mod.id === "dictionary" && typeof search.subtab === "string"
      ? (SUBTAB_LABELS as Record<string, string>)[search.subtab]
      : undefined;
  if (sub) crumbs.push({ label: sub });
  if (sub && typeof search.packet === "string") crumbs.push({ label: search.packet });
  if (crumbs.length < 2) return [];
  delete crumbs[crumbs.length - 1].module;
  return crumbs;
}

function trail(m: NavModule): NavModule[] {
  const parent = m.parent ? BY_ID.get(m.parent) : undefined;
  return parent ? [...trail(parent), m] : [m];
}
