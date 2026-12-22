import {
  parseFacilityList,
  parseNetworkSearch,
  FACILITY_KEYS,
  type DashboardPage,
  type DashboardWindow,
  type FacilityKey,
  type LiveWindow,
  type NetworkSearch,
  type ViewMode,
} from "@/lib/network-dashboard-search";

/** Filters and cross-filters. One reducer, mirrored in the URL by NetworkDashboard. */
export type Filters = {
  /** "info": figures and tables; "visuals": charts. Same pages and filters in both. */
  view: ViewMode;
  page: DashboardPage;
  win: DashboardWindow;
  /** null = every facility */
  fac: FacilityKey[] | null;
  dept: string | null;
  payer: string | null;
};

/** Filters of a page that reads the live tables. */
export type LiveFilters = Omit<Filters, "win"> & { win: LiveWindow };

export type FilterAction =
  | { type: "view"; view: ViewMode }
  | { type: "page"; page: DashboardPage }
  | { type: "window"; win: DashboardWindow }
  /** Filter bar: add or remove one facility. Starting from "all", it selects only that one. */
  | { type: "toggleFacility"; key: FacilityKey }
  /** Chart or table click: only this facility; the same click again clears it. */
  | { type: "focusFacility"; key: FacilityKey }
  | { type: "allFacilities" }
  | { type: "dept"; dept: string | null }
  | { type: "payer"; payer: string | null }
  | { type: "clear" }
  | { type: "load"; filters: Filters };

export function filterReducer(s: Filters, a: FilterAction): Filters {
  switch (a.type) {
    case "view":
      return { ...s, view: a.view };
    case "page":
      return { ...s, page: a.page };
    case "window":
      return { ...s, win: a.win };
    case "toggleFacility": {
      const cur = s.fac;
      if (!cur) return { ...s, fac: [a.key] };
      const next = FACILITY_KEYS.filter((k) => (k === a.key ? !cur.includes(k) : cur.includes(k)));
      return { ...s, fac: next.length === 0 || next.length === FACILITY_KEYS.length ? null : next };
    }
    case "focusFacility":
      return { ...s, fac: s.fac?.length === 1 && s.fac[0] === a.key ? null : [a.key] };
    case "allFacilities":
      return { ...s, fac: null };
    case "dept":
      return { ...s, dept: a.dept === s.dept ? null : a.dept };
    case "payer":
      return { ...s, payer: a.payer === s.payer ? null : a.payer };
    case "clear":
      return { ...s, fac: null, dept: null, payer: null };
    case "load":
      return a.filters;
  }
}

export function filtersFromSearch(search: Record<string, unknown>): Filters {
  const p = parseNetworkSearch(search);
  return {
    view: p.view ?? "info",
    page: p.page ?? "exec",
    win: p.win ?? 24,
    fac: parseFacilityList(p.fac),
    dept: p.dept ?? null,
    payer: p.payer ?? null,
  };
}

export const filtersToSearch = (f: Filters): NetworkSearch =>
  parseNetworkSearch({
    view: f.view === "info" ? undefined : f.view,
    page: f.page === "exec" ? undefined : f.page,
    win: f.win,
    fac: f.fac?.join(","),
    dept: f.dept,
    payer: f.payer,
  });

export const hasFilters = (f: Filters) => !!(f.fac || f.dept || f.payer);
/** True when a department or payer filter is on: visuals without those dimensions then say so. */
export const isPartial = (f: Filters) => !!(f.dept || f.payer);
