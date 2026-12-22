/**
 * URL params of the network dashboard (on /analytics and /system-admin?tab=analytics):
 *
 *   ?view=visuals&page=flow&win=12&fac=memorial,county&dept=Cardiology&payer=Aetna
 *
 * `view` is "info" (figures and tables, the default) or "visuals" (charts); both have the same pages.
 * `win` is 6 or 12 (hours), "7d" or "30d"; without it the window is 24 hours. `page=exec` is kept when given, so a
 * copied link to the plain overview still says which view it means.
 *
 * Parsing never throws. Unrecognised values are dropped, and defaults are left out so a clean link stays clean.
 */
export const DASHBOARD_PAGES = [
  "exec",
  "flow",
  "quality",
  "orders",
  "revenue",
  "terms",
  "compare",
] as const;
export type DashboardPage = (typeof DASHBOARD_PAGES)[number];

/** The two dashboards of the tab. The first one is the default. */
export const VIEW_MODES = ["info", "visuals"] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

/** Hours the live tables can answer. */
export const LIVE_WINDOWS = [6, 12, 24] as const;
export type LiveWindow = (typeof LIVE_WINDOWS)[number];
/** Longer ranges, read from the hourly and daily snapshots. The value is also the URL value. */
export const HISTORY_DAYS = { "7d": 7, "30d": 30 } as const;
export type HistoryWindow = keyof typeof HISTORY_DAYS;
export type DashboardWindow = LiveWindow | HistoryWindow;
export const isHistoryWindow = (w: DashboardWindow): w is HistoryWindow => typeof w === "string";

/** Short, stable URL keys. The order is the display order and the stacking order. */
export const FACILITY_KEYS = ["memorial", "city", "jude", "county", "srik"] as const;
export type FacilityKey = (typeof FACILITY_KEYS)[number];

export type NetworkSearch = {
  view?: ViewMode;
  page?: DashboardPage;
  win?: DashboardWindow;
  fac?: string;
  dept?: string;
  payer?: string;
};

const label = (v: unknown) =>
  typeof v === "string" && v.length <= 60 && /^[\p{L}\p{N} .,&'()/-]+$/u.test(v) ? v : undefined;

/** Comma list to keys in display order; null means every facility. */
export function parseFacilityList(v: unknown): FacilityKey[] | null {
  if (typeof v !== "string") return null;
  const asked = v.split(",");
  const keys = FACILITY_KEYS.filter((k) => asked.includes(k));
  return keys.length === 0 || keys.length === FACILITY_KEYS.length ? null : keys;
}

export function parseNetworkSearch(search: Record<string, unknown>): NetworkSearch {
  // Every key is always present: the router merges this over the raw URL, so an omitted key would leak a bad value.
  const win = search.win;
  return {
    view: VIEW_MODES.find((v) => v === search.view),
    page: DASHBOARD_PAGES.find((p) => p === search.page),
    win:
      win === "7d" || win === "30d"
        ? win
        : ([6, 12] as const).find((h) => h === Number(win as string)),
    fac: parseFacilityList(search.fac)?.join(","),
    dept: label(search.dept),
    payer: label(search.payer),
  };
}
