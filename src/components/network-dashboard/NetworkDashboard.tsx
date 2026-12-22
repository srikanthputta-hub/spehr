import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useNetworkData, useNetworkPatients } from "@/hooks/useNetworkData";
import type { FacilityKey } from "@/lib/network-dashboard-search";
import { DashboardView, WALL_BUTTON_ID } from "./DashboardView";
import { PatientDrawer } from "./PatientDrawer";
import { filterReducer, filtersFromSearch, filtersToSearch } from "./store";
import { ViewsMenu } from "./ViewsMenu";
import { initialFilters, LAST_VIEW_KEY, readStored, writeStored } from "./views";
import { wallZoom } from "./wall";
import { activeFacilities } from "./selectors";
import { isHistoryWindow } from "@/lib/network-dashboard-search";

const THEME_KEY = "nd-theme";
const readTheme = (): "light" | "dark" => (readStored(THEME_KEY) === "dark" ? "dark" : "light");

/** Data, URL and theme around DashboardView. Loaded lazily: this module pulls in the chart library. */
export default function NetworkDashboard() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const [filters, dispatch] = useReducer(filterReducer, search, (s) =>
    initialFilters(s, readStored(LAST_VIEW_KEY)),
  );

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
          view: filters.view, // spelled out, so the address always says which dashboard it opens
        })) as never,
        replace: true,
        resetScroll: false,
      });
    }
  }, [wanted, current, filters, search, navigate]);

  // Remembered for the next visit without a link.
  useEffect(() => {
    writeStored(LAST_VIEW_KEY, wanted);
  }, [wanted]);

  const [theme, setTheme] = useState(readTheme);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [drawer, setDrawer] = useState<{ fac: FacilityKey[] | null } | null>(null);
  const { now, flow, census, completed, quality, orders, revenue, terms, history, dims } =
    useNetworkData(filters.page, filters.win);
  const own = { quality, orders, revenue, terms };

  const [wall, setWall] = useState(false);
  // The list on the Information view of Capacity and flow. No other screen loads patient names by itself.
  const listed =
    !wall && filters.view === "info" && filters.page === "flow" && !isHistoryWindow(filters.win);
  const patients = useNetworkPatients(
    listed
      ? {
          facilities: filters.fac && activeFacilities(filters).map((x) => x.name),
          department: filters.dept,
          payer: filters.payer,
          offset: 0,
        }
      : null,
    true,
  );
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const fit = () => setZoom(wallZoom(window.innerWidth));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const exitWall = useCallback(() => {
    setWall(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    // the button is back after the next render
    setTimeout(() => document.getElementById(WALL_BUTTON_ID)?.focus());
  }, []);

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
      history={{ data: history.data, failed: history.isError }}
      dims={{ data: dims.data, failed: dims.isError }}
      patients={{ data: patients.data, failed: patients.isError }}
      onPatient={(mrn) => void navigate({ to: "/patient/$mrn", params: { mrn } })}
      onRetryPage={() => {
        if (isHistoryWindow(filters.win) && filters.page !== "terms")
          return void Promise.all([history.refetch(), dims.refetch()]);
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
        writeStored(THEME_KEY, next); // refused in a private window: the choice lasts for this visit
      }}
      viewsMenu={
        <ViewsMenu
          filters={filters}
          onApply={(f) => dispatch({ type: "load", filters: f })}
          container={root}
        />
      }
      wall={wall ? { root, zoom, onExit: exitWall } : undefined}
      onWall={() => {
        setWall(true);
        // Refused or missing (an iPhone, an embedded frame): the display still covers the page.
        void root?.requestFullscreen?.().catch(() => undefined);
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
