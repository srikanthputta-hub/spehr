import { parseNetworkSearch, type NetworkSearch } from "@/lib/network-dashboard-search";
import { filtersFromSearch, filtersToSearch, type Filters } from "./store";

/** A named filter bar state. Kept in the reader's browser; the same state travels in the URL. */
export type SavedView = { name: string; search: NetworkSearch };

export const VIEWS_KEY = "nd-views";
export const LAST_VIEW_KEY = "nd-last-view";
export const MAX_VIEWS = 20;
export const MAX_NAME = 40;

const PARAMS = ["view", "page", "win", "fac", "dept", "payer"] as const;

const plain = { fac: null, dept: null, payer: null };
export const PRESETS: { name: string; filters: Filters }[] = [
  { name: "Network today", filters: { view: "info", page: "exec", win: 24, ...plain } },
  { name: "Network today, charts", filters: { view: "visuals", page: "exec", win: 24, ...plain } },
  { name: "Last shift", filters: { view: "info", page: "flow", win: 12, ...plain } },
  { name: "Revenue, 7 days", filters: { view: "info", page: "revenue", win: "7d", ...plain } },
];

const cleanName = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);

export const serializeViews = (views: SavedView[]) => JSON.stringify({ v: 1, views });

/** Never throws. Storage can hold anything, so every view goes through the same check as a URL. */
export function parseViews(raw: string | null): SavedView[] {
  try {
    const list: unknown = JSON.parse(raw ?? "null")?.views;
    if (!Array.isArray(list)) return [];
    const out = new Map<string, SavedView>();
    for (const x of list) {
      const name = typeof x?.name === "string" ? cleanName(x.name) : "";
      if (name && !out.has(name))
        out.set(name, { name, search: filtersToSearch(filtersFromSearch(x.search ?? {})) });
    }
    return [...out.values()].slice(0, MAX_VIEWS);
  } catch {
    return [];
  }
}

/** Adds the view, or replaces the one of the same name in place. The same list back when it cannot be added. */
export function withView(views: SavedView[], name: string, f: Filters): SavedView[] {
  const view = { name: cleanName(name), search: filtersToSearch(f) };
  if (!view.name) return views;
  if (views.some((v) => v.name === view.name))
    return views.map((v) => (v.name === view.name ? view : v));
  return views.length >= MAX_VIEWS ? views : [...views, view];
}

export const sameView = (a: Filters, b: Filters) =>
  JSON.stringify(filtersToSearch(a)) === JSON.stringify(filtersToSearch(b));

/** A link to this view from any page address. View and page are always spelled out, so the link never means "last used". */
export function viewUrl(href: string, f: Filters): string {
  const url = new URL(href);
  for (const k of PARAMS) url.searchParams.delete(k);
  if (url.pathname.replace(/\/$/, "") === "/system-admin") url.searchParams.set("tab", "analytics");
  for (const [k, v] of Object.entries({ ...filtersToSearch(f), view: f.view, page: f.page }))
    if (v !== undefined) url.searchParams.set(k, String(v));
  url.hash = "";
  return url.toString();
}

/** A link with any dashboard parameter wins over the state this browser remembers. */
export function initialFilters(search: Record<string, unknown>, last: string | null): Filters {
  if (Object.values(parseNetworkSearch(search)).some((v) => v !== undefined))
    return filtersFromSearch(search);
  try {
    const stored: unknown = JSON.parse(last ?? "null");
    if (stored && typeof stored === "object")
      return filtersFromSearch(stored as Record<string, unknown>);
  } catch {
    /* not ours, or damaged: start from the defaults */
  }
  return filtersFromSearch(search);
}

/* localStorage throws in private windows and when site data is blocked. */
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
/** False when the browser refused to store it. */
export function writeStored(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
