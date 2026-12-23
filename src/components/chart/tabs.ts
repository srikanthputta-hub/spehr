/**
 * The chart's tabs in their fixed clinical order, and the sections inside each. A section's id is its anchor, so
 * /patient/MRN-1#mar opens Medications at the administration record.
 */
import type { ChartSearchTab } from "@/lib/chart-search";

export type ChartTab =
  "summary" | "results" | "medications" | "orders" | "notes" | "history" | "administrative";

interface TabDef {
  key: ChartTab;
  label: string;
  /** Pressed after "g". */
  shortcut: string;
  sections: { id: string; label: string }[];
}

export const CHART_TABS: TabDef[] = [
  { key: "summary", label: "Summary", shortcut: "s", sections: [] },
  {
    key: "results",
    label: "Results",
    shortcut: "r",
    sections: [
      { id: "laboratory", label: "Laboratory" },
      { id: "imaging", label: "Imaging" },
      { id: "microbiology", label: "Microbiology" },
      { id: "vitals", label: "Vital signs flowsheet" },
    ],
  },
  {
    key: "medications",
    label: "Medications",
    shortcut: "m",
    sections: [
      { id: "mar", label: "Administration record" },
      { id: "not-given", label: "Held, rejected or stopped" },
      { id: "home-medications", label: "Home medications" },
    ],
  },
  {
    key: "orders",
    label: "Orders",
    shortcut: "o",
    sections: [
      { id: "place-orders", label: "Place orders" },
      { id: "order-list", label: "Order list" },
      { id: "diet-activity", label: "Diet and activity" },
      { id: "discharge", label: "Discharge" },
    ],
  },
  {
    key: "notes",
    label: "Notes",
    shortcut: "n",
    sections: [
      { id: "provider-notes", label: "Provider notes" },
      { id: "nursing", label: "Nursing and allied health" },
    ],
  },
  {
    key: "history",
    label: "History",
    shortcut: "h",
    sections: [
      { id: "timeline", label: "Timeline" },
      { id: "problems", label: "Problems and history" },
      { id: "health-management", label: "Health management" },
      { id: "case-history", label: "Admission case history" },
    ],
  },
  {
    key: "administrative",
    label: "Administrative",
    shortcut: "a",
    sections: [
      { id: "demographics", label: "Demographics and account" },
      { id: "encounter", label: "Triage and visits" },
      { id: "invoices", label: "Invoices" },
    ],
  },
];

/** The tab and section an address names; the summary when it names neither. */
export function placeFromHash(hash: string): { tab: ChartTab; section: string | null } {
  const id = hash.replace(/^#/, "");
  const tab = CHART_TABS.find((t) => t.key === id);
  if (tab) return { tab: tab.key, section: null };
  const owner = CHART_TABS.find((t) => t.sections.some((s) => s.id === id));
  return owner ? { tab: owner.key, section: id } : { tab: "summary", section: null };
}

/** Where each kind of chart search result opens. */
export const SEARCH_PLACE: Record<ChartSearchTab, string> = {
  diagnostics: "results",
  medications: "medications",
  providernotes: "notes",
  history: "problems",
};
