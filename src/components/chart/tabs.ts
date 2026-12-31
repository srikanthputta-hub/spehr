/**
 * The chart's tabs in their three rows. A tab's key is its address: /patient/MRN-1#medications opens Medications.
 * The keys include every place a chart search result can open (ChartSearchTab).
 */
export type ChartTab =
  | "diagnostics"
  | "providernotes"
  | "nurse"
  | "medications"
  | "history"
  | "administrative"
  | "otherclinical"
  | "summary"
  | "activity"
  | "flowsheets"
  | "healthmgmt";

export interface TabDef {
  key: ChartTab;
  label: string;
}

export const TABS_ROW1: TabDef[] = [
  { key: "diagnostics", label: "Diagnostics" },
  { key: "providernotes", label: "Provider Notes" },
  { key: "nurse", label: "Nurse/Allied Health" },
  { key: "medications", label: "Medications" },
];
export const TABS_ROW2: TabDef[] = [
  { key: "history", label: "History & Problems" },
  { key: "administrative", label: "Administrative" },
  { key: "otherclinical", label: "Other Clinical" },
];
export const TABS_ROW3: TabDef[] = [
  { key: "summary", label: "Summary" },
  { key: "activity", label: "Activity" },
  { key: "flowsheets", label: "Flowsheets" },
  { key: "healthmgmt", label: "Health Mgmt" },
];
export const CHART_TABS: TabDef[] = [...TABS_ROW3, ...TABS_ROW1, ...TABS_ROW2];

/** Addresses the chart had for a week in December 2026, so saved links still open the right tab. */
const EARLIER: Record<string, ChartTab> = {
  results: "diagnostics",
  laboratory: "diagnostics",
  imaging: "diagnostics",
  microbiology: "otherclinical",
  vitals: "flowsheets",
  mar: "medications",
  "not-given": "medications",
  "home-medications": "history",
  orders: "otherclinical",
  "order-list": "otherclinical",
  "diet-activity": "otherclinical",
  notes: "providernotes",
  "provider-notes": "providernotes",
  nursing: "nurse",
  timeline: "activity",
  problems: "history",
  "health-management": "healthmgmt",
  demographics: "administrative",
  invoices: "administrative",
};

/** The tab an address names; the summary when it names none. */
export function tabFromHash(hash: string): ChartTab {
  const id = hash.replace(/^#/, "");
  return (
    CHART_TABS.find((t) => t.key === id)?.key ??
    new Map(Object.entries(EARLIER)).get(id) ??
    "summary"
  );
}
