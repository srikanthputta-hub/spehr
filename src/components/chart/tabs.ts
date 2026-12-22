export type TabKey =
  | "summary"
  | "activity"
  | "flowsheets"
  | "healthmgmt"
  | "diagnostics"
  | "providernotes"
  | "nurse"
  | "medications"
  | "history"
  | "administrative"
  | "otherclinical";

// Clinical style — two tab rows
export const TABS_ROW1: { key: TabKey; label: string }[] = [
  { key: "diagnostics", label: "Diagnostics" },
  { key: "providernotes", label: "Provider Notes" },
  { key: "nurse", label: "Nurse/Allied Health" },
  { key: "medications", label: "Medications" },
];
export const TABS_ROW2: { key: TabKey; label: string }[] = [
  { key: "history", label: "History & Problems" },
  { key: "administrative", label: "Administrative" },
  { key: "otherclinical", label: "Other Clinical" },
];
export const TABS_ROW3: { key: TabKey; label: string }[] = [
  { key: "summary", label: "Summary" },
  { key: "activity", label: "Activity" },
  { key: "flowsheets", label: "Flowsheets" },
  { key: "healthmgmt", label: "Health Mgmt" },
];

export const ALL_TABS = [...TABS_ROW3, ...TABS_ROW1, ...TABS_ROW2];
