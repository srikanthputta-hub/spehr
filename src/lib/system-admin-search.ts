import { parseNetworkSearch, type NetworkSearch, type ViewMode } from "./network-dashboard-search";

/**
 * URL search params for /system-admin.
 *
 *   /system-admin?tab=dictionary&subtab=autoterm&packet=<slug>
 *   /system-admin?tab=dictionary&subtab=autoterm&view=attention   (human-only list)
 *   /system-admin?tab=analytics&view=visuals&page=flow&fac=county   (network dashboard view and filters)
 *
 * Parsing never throws: anything unrecognised is dropped, so a stale or
 * hand-edited link falls back to the page's normal defaults.
 */
export const SYSTEM_ADMIN_TAB_IDS = [
  "feature_controls",
  "users",
  "audit",
  "analytics",
  "dictionary",
  "fhir_interop",
] as const;
export type SystemAdminTabId = (typeof SYSTEM_ADMIN_TAB_IDS)[number];

export const DICTIONARY_SUBTAB_IDS = [
  "library",
  "crossmap",
  "audits",
  "matrix",
  "safety",
  "autoterm",
  "taxonomy",
] as const;
export type DictionarySubtabId = (typeof DICTIONARY_SUBTAB_IDS)[number];

export type SystemAdminSearch = {
  tab?: SystemAdminTabId;
  subtab?: DictionarySubtabId;
  packet?: string;
  /**
   * On the dictionary tab: only "attention" (the human-only list of the Auto Terminologist) exists besides the board.
   * On the analytics tab: which of the two dashboards is open.
   */
  view?: "attention" | ViewMode;
} & Omit<NetworkSearch, "view">;

/** kebab-case packet slug (matches the contract's slug convention). */
export const PACKET_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function parseSystemAdminSearch(search: Record<string, unknown>): SystemAdminSearch {
  // Every key is always present (undefined when invalid): the router merges the validated
  // object over the raw URL search, so an omitted key would let a rejected raw value leak through.
  const out: SystemAdminSearch = {
    tab: undefined,
    subtab: undefined,
    packet: undefined,
    view: undefined,
    ...parseNetworkSearch({}),
  };
  const tab = search.tab;
  if (typeof tab === "string" && (SYSTEM_ADMIN_TAB_IDS as readonly string[]).includes(tab)) {
    out.tab = tab as SystemAdminTabId;
  }
  const subtab = search.subtab;
  if (typeof subtab === "string" && (DICTIONARY_SUBTAB_IDS as readonly string[]).includes(subtab)) {
    out.subtab = subtab as DictionarySubtabId;
  }
  const packet = search.packet;
  if (typeof packet === "string" && packet.length <= 100 && PACKET_SLUG_RE.test(packet)) {
    out.packet = packet;
    // A packet link only makes sense on the Auto Terminologist subtab of the dictionary tab.
    out.tab = "dictionary";
    out.subtab = "autoterm";
  } else if (search.view === "attention") {
    // The attention view only exists on the Auto Terminologist subtab (a packet link wins over it).
    out.view = "attention";
    out.tab = "dictionary";
    out.subtab = "autoterm";
  }
  if (out.tab === "analytics") Object.assign(out, parseNetworkSearch(search));
  return out;
}
