import { useEffect, useReducer, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useNetworkData } from "@/hooks/useNetworkData";
import type { FacilityKey } from "@/lib/network-dashboard-search";
import { DashboardView } from "./DashboardView";
import { PatientDrawer } from "./PatientDrawer";
import { filterReducer, filtersFromSearch, filtersToSearch } from "./store";

const THEME_KEY = "nd-theme";
const readTheme = (): "light" | "dark" => {
  try {
    return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
};

/** Data, URL and theme around DashboardView. Loaded lazily: this module pulls in the chart library. */
export default function NetworkDashboard() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const [filters, dispatch] = useReducer(filterReducer, search, filtersFromSearch);

  // The reducer leads and the URL follows. `ours` holds what we wrote and have not seen arrive yet, so a change made
  // elsewhere (back, forward, a link) is told apart from our own write and loaded instead of overwritten.
  const wanted = JSON.stringify(filtersToSearch(filters));
  const current = JSON.stringify(filtersToSearch(filtersFromSearch(search)));
  const seen = useRef(current);
  const written = useRef(current);
  const ours = useRef(new Set<string>());
  useEffect(() => {
    const moved = current !== seen.current;
    seen.current = current;
    if (moved && !ours.current.has(current)) {
      written.current = current;
      ours.current.clear();
      dispatch({ type: "load", filters: filtersFromSearch(search) });
      return;
    }
    if (moved && current === written.current) ours.current.clear();
    if (wanted !== written.current) {
      written.current = wanted;
      ours.current.add(wanted);
      void navigate({
        to: ".",
        search: ((prev: Record<string, unknown>) => ({
          ...prev,
          ...filtersToSearch(filters),
        })) as never,
        replace: true,
        resetScroll: false,
      });
    }
  }, [wanted, current, filters, search, navigate]);

  const [theme, setTheme] = useState(readTheme);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [drawer, setDrawer] = useState<{ fac: FacilityKey[] | null } | null>(null);
  const { now, flow, census, completed, quality, orders, revenue, terms } = useNetworkData(
    filters.page,
  );
  const own = { quality, orders, revenue, terms };

  return (
    <DashboardView
      rootRef={setRoot}
      now={now.data}
      flow={flow.data}
      census={census.data}
      censusFailed={census.isError}
      completed={completed.data}
      completedFailed={completed.isError}
      quality={{ data: quality.data, failed: quality.isError }}
      orders={{ data: orders.data, failed: orders.isError }}
      revenue={{ data: revenue.data, failed: revenue.isError }}
      terms={{ data: terms.data, failed: terms.isError }}
      onRetryPage={() => {
        if (filters.page in own) void own[filters.page as keyof typeof own].refetch();
      }}
      onDictionary={(subtab) =>
        void navigate({ to: "/system-admin", search: { tab: "dictionary", subtab } })
      }
      failed={now.isError || flow.isError}
      onRetry={() => void Promise.all([now.refetch(), flow.refetch()])}
      filters={filters}
      dispatch={dispatch}
      onPatients={(fac) => setDrawer({ fac })}
      theme={theme}
      onTheme={() => {
        const next = theme === "dark" ? "light" : "dark";
        setTheme(next);
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch {
          /* private window: the choice lasts for this visit */
        }
      }}
    >
      <PatientDrawer
        open={drawer !== null}
        onClose={() => setDrawer(null)}
        filters={filters}
        facilities={drawer?.fac ?? null}
        container={root}
      />
    </DashboardView>
  );
}
