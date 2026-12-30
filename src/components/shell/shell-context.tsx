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
  type Crumb,
  type NavModule,
  type RoleConfig,
  moduleSearch,
} from "./nav-config";
import { signInForPath, signInFromStored, signInOf, type SignIn, type SignInId } from "./sign-in";
import { addOpenChart, closeAllCharts, openChartsStore } from "./open-charts";
import { recentPatientsStore, rememberAction, rememberPatient } from "./recents";
import { listName } from "@/lib/patient-name";
import { useLocalStore } from "./local-store";

const ROLE_KEY = "spehr.activeRole";

interface ShellContextValue {
  /** The person signed in: their role and home page. */
  signIn: SignIn;
  /** The page to go back to from a chart: the open one, or the one the chart was opened from. */
  page: NavModule;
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
  switchRole: (id: SignInId) => void;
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
  const [stored, setStored] = useState<SignInId | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [from, setFrom] = useState<NavModule | null>(null);

  // The role gateway writes the role just before it navigates, so it is read again on every page change. A visitor who
  // chose none is the person whose page they opened first, and stays that person on the next page.
  useEffect(() => {
    let next: SignInId | null = null;
    try {
      next = signInFromStored(window.localStorage.getItem(ROLE_KEY));
    } catch {
      /* storage blocked: the page's own role is used */
    }
    if (pathname !== "/") setStored((now) => next ?? now ?? signInForPath(pathname));
  }, [pathname]);

  const signIn = signInOf(stored ?? signInForPath(pathname));
  const role = signIn.role;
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
        const patient = {
          mrn: data.mrn,
          name: listName(data),
          dob: data.dob ?? null,
          facility: data.facility_name ?? null,
        };
        rememberPatient(patient);
        openChartsStore.set((l) => addOpenChart(l, patient));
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
    (next: SignInId) => {
      closeAllCharts();
      if (next === "EHR") {
        try {
          window.localStorage.setItem(ROLE_KEY, next);
        } catch {
          /* storage blocked: kept in memory */
        }
      } else {
        setActiveRole(signInOf(next).staff);
      }
      setStored(next);
      openModule(signInOf(next).home);
    },
    [openModule, setActiveRole],
  );
  const signOut = useCallback(() => {
    closeAllCharts();
    void supabase.auth
      .signOut()
      .catch(() => {})
      .then(() => navigate({ to: "/" }))
      .catch(() => {});
  }, [navigate]);

  const value = useMemo<ShellContextValue>(
    () => ({
      signIn,
      page: active ?? from ?? signIn.home,
      role,
      staffName: STAFF_BY_FACILITY[facility][signIn.staff].name,
      ...railModules(role.role, active),
      active,
      mrn,
      crumbs: breadcrumbs(pathname, search, from ?? signIn.home, patientName),
      openModule,
      openPatient,
      switchRole,
      signOut,
      paletteOpen,
      setPaletteOpen,
    }),
    [
      signIn,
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
