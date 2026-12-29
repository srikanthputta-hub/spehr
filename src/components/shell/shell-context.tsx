import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { STAFF_BY_FACILITY, useFacility } from "@/lib/facility-context";
import {
  activeModule,
  breadcrumbs,
  chartMrn,
  moduleById,
  railModules,
  roleConfig,
  roleForPath,
  roleHome,
  shellRoleFromStored,
  type Crumb,
  type NavModule,
  type RoleConfig,
  type ShellRole,
} from "./nav-config";
import { hitName } from "./palette-search";
import { recentPatientsStore, rememberAction, rememberPatient } from "./recents";
import { useLocalStore } from "./local-store";

const ROLE_KEY = "spehr.activeRole";

interface ShellContextValue {
  role: RoleConfig;
  staffName: string;
  own: NavModule[];
  other: NavModule[];
  /** The module on screen; on a chart, none. */
  active: NavModule | null;
  /** The open chart's MRN. */
  mrn: string | null;
  crumbs: Crumb[];
  openModule: (m: NavModule) => void;
  openPatient: (mrn: string) => void;
  switchRole: (role: ShellRole) => void;
  signOut: () => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
}

const ShellContext = createContext<ShellContextValue | null>(null);

export function useShell(): ShellContextValue {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell must be used inside ShellProvider");
  return ctx;
}

/** The pages above the open one; none outside the shell (a chart in a frame, a test). */
export const useCrumbs = (): Crumb[] => useContext(ShellContext)?.crumbs ?? [];

const moduleSearch = (m: NavModule) => (m.tab ? { tab: m.tab } : {});

/** Link props of a module. Several modules share a route, so only an exact match of the search params is current. */
export const moduleLink = (m: NavModule) => ({
  to: m.to as never,
  search: moduleSearch(m) as never,
  activeOptions: { exact: true, includeSearch: true },
});

export function ShellProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const { facility, setActiveRole } = useFacility();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useRouterState({
    select: (s) => s.location.search as { tab?: unknown; subtab?: unknown; packet?: unknown },
  });
  const [stored, setStored] = useState<ShellRole | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [from, setFrom] = useState<NavModule | null>(null);

  // The role gateway writes the role just before it navigates, so it is read again on every page change.
  useEffect(() => {
    try {
      const next = shellRoleFromStored(window.localStorage.getItem(ROLE_KEY));
      if (next) setStored(next);
    } catch {
      /* storage blocked: the page's own role is used */
    }
  }, [pathname]);

  const roleId = stored ?? roleForPath(pathname);
  const role = roleConfig(roleId);
  const active = activeModule(pathname, search);
  const activeId = active?.id;
  const mrn = chartMrn(pathname);

  // The page a chart is opened from heads its breadcrumbs, and pages are listed under recent actions.
  useEffect(() => {
    const m = activeId ? moduleById(activeId) : undefined;
    if (!m) return;
    setFrom(m);
    rememberAction(m.id);
  }, [activeId]);

  // Opening a chart, from anywhere, makes its patient the most recent one.
  useEffect(() => {
    if (!mrn) return;
    let cancelled = false;
    void supabase
      .from("patients")
      .select("mrn, first_name, last_name, dob, facility_name")
      .eq("mrn", mrn)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled || !data) return;
        rememberPatient({
          mrn: data.mrn,
          name: hitName(data),
          dob: data.dob ?? null,
          facility: data.facility_name ?? null,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [mrn]);

  const recent = useLocalStore(recentPatientsStore);
  const patientName = mrn ? recent.find((p) => p.mrn === mrn)?.name : null;

  const openModule = useCallback(
    (m: NavModule) => {
      navigate({ to: m.to, search: moduleSearch(m) } as never).catch(() => {});
    },
    [navigate],
  );
  const openPatient = useCallback(
    (id: string) => {
      navigate({ to: "/patient/$mrn", params: { mrn: id } }).catch(() => {});
    },
    [navigate],
  );
  const switchRole = useCallback(
    (next: ShellRole) => {
      if (next === "EHR") {
        try {
          window.localStorage.setItem(ROLE_KEY, next);
        } catch {
          /* storage blocked: kept in memory */
        }
      } else {
        setActiveRole(roleConfig(next).staff);
      }
      setStored(next);
      openModule(roleHome(next));
    },
    [openModule, setActiveRole],
  );
  const signOut = useCallback(() => {
    void supabase.auth
      .signOut()
      .catch(() => {})
      .then(() => navigate({ to: "/" }))
      .catch(() => {});
  }, [navigate]);

  const value = useMemo<ShellContextValue>(
    () => ({
      role,
      staffName: STAFF_BY_FACILITY[facility][role.staff].name,
      ...railModules(role.role, active),
      active,
      mrn,
      crumbs: breadcrumbs(pathname, search, from ?? roleHome(role.role), patientName),
      openModule,
      openPatient,
      switchRole,
      signOut,
      paletteOpen,
      setPaletteOpen,
    }),
    [
      role,
      facility,
      active,
      mrn,
      pathname,
      search,
      from,
      patientName,
      openModule,
      openPatient,
      switchRole,
      signOut,
      paletteOpen,
    ],
  );
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}
