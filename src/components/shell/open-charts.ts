import { createLocalStore } from "./local-store";
import { parseRecentPatients, type RecentPatient } from "./recents";

/** As many charts as fit beside each other; opening one more closes the one opened first. */
export const MAX_OPEN_CHARTS = 6;

/** The patients whose charts are open, in the order they were opened, until they are closed or the person changes. */
export const openChartsStore = createLocalStore("spehr.openCharts", (raw) =>
  parseRecentPatients(raw).slice(-MAX_OPEN_CHARTS),
);

/** A chart that is open already keeps its place. */
export function addOpenChart(list: RecentPatient[], p: RecentPatient): RecentPatient[] {
  return list.some((x) => x.mrn === p.mrn)
    ? list.map((x) => (x.mrn === p.mrn ? p : x))
    : [...list, p].slice(-MAX_OPEN_CHARTS);
}

export const closeChart = (mrn: string) =>
  openChartsStore.set((l) => l.filter((p) => p.mrn !== mrn));

export const closeAllCharts = () => openChartsStore.set([]);
