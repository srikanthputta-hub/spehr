import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ComponentType,
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { BarChart3, Maximize2, Moon, Sun, Table2, Users } from "lucide-react";
import {
  HISTORY_DAYS,
  isHistoryWindow,
  type DashboardPage,
  type FacilityKey,
  type ViewMode,
} from "@/lib/network-dashboard-search";
import { ExportContext } from "./export";
import { cardId, ViewContext } from "./view-context";
import { History } from "./pages/History";
import type { DimHistory, History as HistoryData } from "./history";
import { WallBar } from "./WallBar";
import { FilterBar } from "./FilterBar";
import { Executive } from "./pages/Executive";
import { Flow } from "./pages/Flow";
import { Quality } from "./pages/Quality";
import { Orders } from "./pages/Orders";
import { Revenue } from "./pages/Revenue";
import { Terminology } from "./pages/Terminology";
import { Compare } from "./pages/Compare";
import type { Loaded, OrdersCube, QualityCube, RevenueCube, TerminologyData } from "./insights";
import { NOT_RECORDED, toolbarButton as button } from "./tokens";
import { plural, utcTime } from "./format";
import type { FilterAction, Filters, LiveFilters } from "./store";
import {
  activeFacilities,
  applyFilters,
  filterOptions,
  inWindow,
  measure,
  type CensusSeries,
  type CompletedDays,
  type FlowCube,
  type NowData,
  type PatientPage,
} from "./selectors";

export type PageProps = {
  now: NowData;
  flow: FlowCube;
  census?: CensusSeries;
  censusFailed?: boolean;
  completed?: CompletedDays;
  completedFailed?: boolean;
  /** Each page's own data, loaded only while the page is open. */
  quality?: Loaded<QualityCube>;
  orders?: Loaded<OrdersCube>;
  revenue?: Loaded<RevenueCube>;
  terms?: Loaded<TerminologyData>;
  /** Try the open page's own data again. */
  onRetryPage: () => void;
  /** Open the Medical Dictionary: the value set library, or the authoring board. */
  onDictionary: (subtab: "library" | "autoterm") => void;
  filters: LiveFilters;
  dispatch: Dispatch<FilterAction>;
  /** First page of the admitted patients in the filter, past target first. Loaded for the Information view only. */
  patients?: Loaded<PatientPage>;
  /** Open a patient chart. */
  onPatient?: (mrn: string) => void;
  /** Open the patient list, for these facilities or for the page filter. */
  onPatients: (fac: FacilityKey[] | null) => void;
};

export type ViewProps = Omit<PageProps, "now" | "flow" | "filters"> & {
  filters: Filters;
  /** Snapshot data of the 7 and 30-day windows. */
  history?: Loaded<HistoryData>;
  dims?: Loaded<DimHistory>;
  now?: NowData;
  flow?: FlowCube;
  /** The last refresh of the core data failed. */
  failed?: boolean;
  onRetry: () => void;
  theme: "light" | "dark";
  onTheme: () => void;
  rootRef?: Ref<HTMLDivElement>;
  /** The saved views button. */
  viewsMenu?: ReactNode;
  /** Set while the wall display is open. `zoom` enlarges the whole layout. */
  wall?: { root: HTMLElement | null; zoom: number; onExit: () => void };
  onWall?: () => void;
  children?: ReactNode;
};

const VIEWS: { id: ViewMode; label: string; Icon: typeof Table2; about: string }[] = [
  {
    id: "info",
    label: "Information",
    Icon: Table2,
    about: "Every figure, list and table. Sort by a column, download any table as CSV.",
  },
  {
    id: "visuals",
    label: "Visuals",
    Icon: BarChart3,
    about: "Every chart. Select a chart title to open its table in Information.",
  },
];
const PAGES: { id: DashboardPage; label: string }[] = [
  { id: "exec", label: "Executive overview" },
  { id: "flow", label: "Capacity and flow" },
  { id: "quality", label: "Quality and safety" },
  { id: "orders", label: "Orders and results" },
  { id: "revenue", label: "Revenue cycle" },
  { id: "terms", label: "Terminology intelligence" },
  { id: "compare", label: "Facility compare" },
];
const BODY: Record<DashboardPage, ComponentType<PageProps>> = {
  exec: Executive,
  flow: Flow,
  quality: Quality,
  orders: Orders,
  revenue: Revenue,
  terms: Terminology,
  compare: Compare,
};

export const WALL_BUTTON_ID = "nd-wall-button";

/** Window and filters in words: on the wall display, and in the names of exported files. */
const scopeParts = (f: Filters) => {
  if (f.page === "terms") return [];
  const long = isHistoryWindow(f.win);
  return [
    isHistoryWindow(f.win) ? `${HISTORY_DAYS[f.win]} days` : `${f.win}h`,
    ...(f.fac ? activeFacilities(f).map((x) => x.short) : []),
    ...(long ? [] : [f.dept, f.payer].filter((x) => x !== null)),
  ];
};

/** Presentation only: data and filters come in as props, so tests and screenshots need no server. */
export function DashboardView(p: ViewProps) {
  const { now, flow, filters, dispatch, wall } = p;
  const ready = now && flow;
  const Page = BODY[filters.page];
  const { win } = filters;
  // A wall screen is read from across the room, so it shows charts whatever view it was opened from.
  const view: ViewMode = wall ? "visuals" : filters.view;
  const history = isHistoryWindow(win) && filters.page !== "terms";
  // The terminology page has no window, so any live one will do for it.
  const live: LiveFilters = { ...filters, view, win: isHistoryWindow(win) ? 24 : win };
  const missing =
    flow && !history
      ? measure(
          inWindow(applyFilters(flow.rows, { ...live, dept: null }), live.win).filter(
            (r) => r.dept === NOT_RECORDED,
          ),
          "adm",
        )
      : 0;
  const parts = scopeParts(filters);
  const asOf = history ? p.history?.data?.as_of : now?.as_of;
  const index = PAGES.findIndex((t) => t.id === filters.page);
  const status = !ready
    ? p.failed
      ? "Not connected"
      : "Loading…"
    : p.failed
      ? `Could not refresh. Showing data from ${utcTime(now.as_of)} UTC`
      : `Live, updated ${utcTime(now.as_of)} UTC`;

  // From a chart to its table: the table is only there after the switch, so the target waits for it.
  const target = useRef<string | null>(null);
  const openTable = useCallback(
    (title: string) => {
      target.current = cardId(title);
      dispatch({ type: "view", view: "info" });
    },
    [dispatch],
  );
  useEffect(() => {
    if (!target.current || view !== "info") return;
    const card = document.getElementById(target.current);
    target.current = null;
    card?.scrollIntoView({ block: "start" });
    card?.focus({ preventScroll: true });
    // shows which card it was, then fades
    card?.animate?.(
      [{ boxShadow: "0 0 0 2px var(--nd-accent)" }, { boxShadow: "0 0 0 2px transparent" }],
      { duration: 2400, easing: "ease-in" },
    );
  }, [view]);
  const context = useMemo(
    () => ({ view, openTable: view === "visuals" && !wall ? openTable : null }),
    [view, wall, openTable],
  );

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: PAGES.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = PAGES[(to + PAGES.length) % PAGES.length];
    dispatch({ type: "page", page: next.id });
    document.getElementById(`nd-tab-${next.id}`)?.focus();
  };

  return (
    <div
      ref={p.rootRef}
      data-testid="network-dashboard"
      className={`nd-root ${p.theme === "dark" ? "dark" : ""} bg-nd-bg px-4 pb-6 text-[max(0.8125rem,11px)] leading-[1.45] text-nd-ink sm:px-6 ${
        wall ? "nd-wall fixed inset-0 z-50 overflow-y-auto" : "rounded-xl"
      }`}
    >
      <ExportContext.Provider value={{ parts: parts.map((x, i) => (i ? x : `${x} view`)), asOf }}>
        <div style={wall ? { zoom: wall.zoom } : undefined}>
          {wall ? (
            <WallBar
              root={wall.root}
              title={PAGES[index].label}
              index={index}
              count={PAGES.length}
              scope={parts.join(", ")}
              status={status}
              onPage={(i) => dispatch({ type: "page", page: PAGES[i].id })}
              onExit={wall.onExit}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-2.5 pt-4">
                <h1 className="text-xl font-semibold tracking-tight">Network performance</h1>
                <span
                  className="inline-flex items-center gap-1.5 text-xs text-nd-ink-2"
                  role="status"
                >
                  {ready && (
                    <i
                      aria-hidden
                      className={`h-2 w-2 rounded-full ${p.failed ? "bg-warning" : "animate-pulse bg-success"}`}
                    />
                  )}
                  {status}
                </span>
                <div className="flex flex-wrap gap-1.5 sm:ml-auto">
                  {p.viewsMenu}
                  <button type="button" className={button} onClick={() => p.onPatients(null)}>
                    <Users className="h-[15px] w-[15px]" aria-hidden />
                    Patients
                  </button>
                  {p.onWall && (
                    <button id={WALL_BUTTON_ID} type="button" className={button} onClick={p.onWall}>
                      <Maximize2 className="h-[15px] w-[15px]" aria-hidden />
                      Wall display
                    </button>
                  )}
                  <button
                    type="button"
                    className={button}
                    onClick={p.onTheme}
                    aria-label={`Switch the dashboard to ${p.theme === "dark" ? "light" : "dark"} colours`}
                  >
                    {p.theme === "dark" ? (
                      <Sun className="h-[15px] w-[15px]" aria-hidden />
                    ) : (
                      <Moon className="h-[15px] w-[15px]" aria-hidden />
                    )}
                    {p.theme === "dark" ? "Light" : "Dark"}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 pb-2">
                <div
                  role="group"
                  aria-label="Dashboard view"
                  className="inline-flex gap-0.5 rounded-lg border border-nd-line bg-nd-mark-soft p-0.5"
                >
                  {VIEWS.map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={view === id}
                      onClick={() => dispatch({ type: "view", view: id })}
                      className="inline-flex h-8 items-center gap-2 rounded-md px-3.5 text-[max(0.8125rem,11px)] font-medium text-nd-ink-2 hover:text-nd-ink aria-pressed:bg-nd-card aria-pressed:font-semibold aria-pressed:text-nd-ink aria-pressed:shadow-sm aria-pressed:ring-1 aria-pressed:ring-nd-line-2"
                    >
                      <Icon className="h-4 w-4" aria-hidden />
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-nd-ink-2">{VIEWS.find((v) => v.id === view)!.about}</p>
              </div>

              <div
                role="tablist"
                aria-label="Dashboard pages"
                className="flex gap-[22px] overflow-x-auto border-b border-nd-line"
              >
                {PAGES.map((t, i) => {
                  const on = filters.page === t.id;
                  return (
                    <button
                      key={t.id}
                      id={`nd-tab-${t.id}`}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      aria-controls="nd-panel"
                      tabIndex={on ? 0 : -1}
                      onClick={() => dispatch({ type: "page", page: t.id })}
                      onKeyDown={(e) => onTabKey(e, i)}
                      className={`whitespace-nowrap border-b-2 pb-2.5 pt-2 -outline-offset-2 ${
                        on
                          ? "border-nd-accent font-semibold"
                          : "border-transparent font-medium text-nd-ink-2 hover:text-nd-ink"
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {filters.page === "terms" ? (
                <p className="py-3 text-nd-ink-2">
                  Value sets are shared by the whole network, so facility and time filters do not
                  apply on this page.
                </p>
              ) : (
                <FilterBar
                  filters={filters}
                  dispatch={dispatch}
                  departments={filterOptions(flow, now, "dept", filters.dept)}
                  payers={filterOptions(flow, now, "payer", filters.payer)}
                  windowOnly={filters.page === "compare"}
                  history={history}
                />
              )}
            </>
          )}

          <div
            id="nd-panel"
            {...(wall ? {} : { role: "tabpanel", "aria-labelledby": `nd-tab-${filters.page}` })}
          >
            <ViewContext.Provider value={context}>
              {history ? (
                <History
                  filters={{ ...filters, view }}
                  dispatch={dispatch}
                  onRetryPage={p.onRetryPage}
                  history={p.history}
                  dims={p.dims}
                />
              ) : !ready ? (
                p.failed ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-nd-line bg-nd-card px-6 py-14 text-center"
                  >
                    <p className="text-base font-semibold">
                      The network figures could not be loaded
                    </p>
                    <p className="mx-auto mt-1 max-w-md text-nd-ink-2">
                      The dashboard keeps retrying by itself. If this persists, check that the
                      dashboard database functions are installed.
                    </p>
                    <button type="button" className={`${button} mt-4`} onClick={p.onRetry}>
                      Try again
                    </button>
                  </div>
                ) : (
                  <DashboardSkeleton />
                )
              ) : (
                <Page {...p} filters={live} now={now} flow={flow} />
              )}
            </ViewContext.Provider>
          </div>

          <p className="mt-3.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-nd-ink-2">
            <span>Times are UTC. All patients are synthetic.</span>
            {missing > 0 && filters.page !== "terms" && (
              <span>
                Department is missing on {plural(missing, "admission")} in the last {live.win}{" "}
                hours, shown as Not recorded.
              </span>
            )}
          </p>
        </div>
        {p.children}
      </ExportContext.Provider>
    </div>
  );
}

/** Card-shaped placeholders in the layout of the overview, so nothing jumps when the data arrives. */
export function DashboardSkeleton() {
  const box = "animate-pulse rounded-lg border border-nd-line bg-nd-card";
  return (
    <div aria-busy="true" className="grid grid-cols-12 gap-3">
      <span className="sr-only">Loading network figures</span>
      <div className={`${box} col-span-12 h-[266px] min-[1100px]:col-span-4`} />
      <div className="col-span-12 grid grid-cols-2 gap-3 min-[900px]:grid-cols-3 min-[1100px]:col-span-8">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className={`${box} h-[127px]`} />
        ))}
      </div>
      <div className={`${box} col-span-12 h-[350px] min-[1100px]:col-span-8`} />
      <div className={`${box} col-span-12 h-[350px] min-[1100px]:col-span-4`} />
    </div>
  );
}
