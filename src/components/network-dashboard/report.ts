/** Small helpers the tables of the Information view share. */
import type { Dispatch } from "react";
import type { FacilityKey } from "@/lib/network-dashboard-search";
import { money, type TableData } from "./export";
import { pct } from "./format";
import type { ReportRow } from "./ReportTable";
import type { Bar, FacilityStats, NowData } from "./selectors";
import type { FilterAction, Filters } from "./store";
import { LEVEL_LABEL } from "./thresholds";
import { FACILITIES } from "./tokens";

/** Status words in order of urgency, for sorting. */
export const LEVELS = [LEVEL_LABEL.act, LEVEL_LABEL.watch, LEVEL_LABEL.steady];

/** A facility row: its colour, and selecting it filters the page. */
export const facilityRows =
  (f: Filters, dispatch: Dispatch<FilterAction>) =>
  (key: FacilityKey): ReportRow => ({
    color: FACILITIES.find((x) => x.key === key)!.color,
    selected: !!f.fac?.includes(key),
    onSelect: () => dispatch({ type: "focusFacility", key }),
  });

/** Ranked counts with the share of their sum. */
export function shareTable(
  name: string,
  count: string,
  bars: Bar[],
  label: (key: string) => string = (k) => k,
): TableData {
  const all = bars.reduce((n, b) => n + b.value, 0);
  return {
    head: [name, count, "Share"],
    rows: bars.map((b) => [label(b.key), b.value, pct(b.value, all)]),
  };
}

/** What waits at each facility: alerts, unpaid invoices, booked visits. */
export const workTable = (now: NowData, stats: FacilityStats[]): TableData => ({
  head: [
    "Facility",
    "Alerts waiting",
    "Alerts raised, 24h",
    "Open invoices",
    "Open receivables (USD)",
    "Booked, next 24h",
  ],
  rows: stats.map((s) => {
    const at = <T extends { fac: string }>(rows: T[]) => rows.find((r) => r.fac === s.name);
    const ar = at(now.ar);
    return [
      s.name,
      at(now.alerts)?.open ?? 0,
      at(now.alerts)?.raised_24h ?? 0,
      ar?.n ?? 0,
      money(ar?.amt ?? 0),
      at(now.booked_24h)?.n ?? 0,
    ];
  }),
});
