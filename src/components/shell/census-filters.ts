import type { AlertSeverity } from "@/lib/clinical-alert";
import { FACILITIES, type Facility } from "@/lib/facility-context";
import { createLocalStore } from "./local-store";

export const ACUITY_OPTIONS = [
  { value: "critical", label: "Critical" },
  { value: "warning", label: "Warning" },
  { value: "none", label: "No active alert" },
] as const satisfies ReadonlyArray<{ value: AlertSeverity; label: string }>;

export const STATUS_OPTIONS = [
  { value: "safety", label: "Safety alert pending" },
  { value: "labs", label: "Unread lab results" },
  { value: "new", label: "Admitted in the last 24 h" },
  { value: "limited", label: "Code status limited" },
] as const;
export type CensusStatus = (typeof STATUS_OPTIONS)[number]["value"];

/** Empty string means any. */
export interface CensusFilter {
  department: string;
  acuity: AlertSeverity | "";
  status: CensusStatus | "";
}

export const NO_FILTER: CensusFilter = { department: "", acuity: "", status: "" };
export const UNASSIGNED = "Unassigned";

export interface CensusFilterRow {
  department: string | null | undefined;
  acuity: AlertSeverity;
  safetyAlert: boolean;
  unreadLabs: boolean | null | undefined;
  admittedAt: string | null | undefined;
  codeStatus: string | null | undefined;
}

export const isFiltered = (f: CensusFilter) => !!(f.department || f.acuity || f.status);
export const departmentOf = (d: string | null | undefined) => d?.trim() || UNASSIGNED;

const DAY_MS = 86_400_000;

export function matchesCensusFilter(row: CensusFilterRow, f: CensusFilter, now: number): boolean {
  if (f.department && departmentOf(row.department) !== f.department) return false;
  if (f.acuity && row.acuity !== f.acuity) return false;
  switch (f.status) {
    case "safety":
      return row.safetyAlert;
    case "labs":
      return !!row.unreadLabs;
    case "new": {
      const t = Date.parse(row.admittedAt ?? "");
      return !Number.isNaN(t) && now - t < DAY_MS;
    }
    case "limited": {
      const code = (row.codeStatus ?? "").trim().toLowerCase();
      return code !== "" && code !== "full code";
    }
    default:
      return true;
  }
}

/** The departments on the floor, plus the selected one when it has nobody right now. */
export function departmentOptions(
  rows: Array<{ department?: string | null }>,
  selected: string,
): string[] {
  const all = new Set(rows.map((r) => departmentOf(r.department)));
  if (selected) all.add(selected);
  return [...all].sort((a, b) => a.localeCompare(b));
}

export interface CensusPreset extends CensusFilter {
  name: string;
  facility: Facility;
}

export const MAX_PRESETS = 20;

export function parsePresets(raw: unknown): CensusPreset[] {
  if (!Array.isArray(raw)) return [];
  const out: CensusPreset[] = [];
  for (const r of raw as Array<Record<string, unknown> | null>) {
    const name = typeof r?.name === "string" ? r.name.trim() : "";
    if (!name || out.some((p) => p.name === name)) continue;
    if (!(FACILITIES as readonly unknown[]).includes(r!.facility)) continue;
    out.push({
      name,
      facility: r!.facility as Facility,
      department: typeof r!.department === "string" ? r!.department : "",
      acuity: ACUITY_OPTIONS.find((o) => o.value === r!.acuity)?.value ?? "",
      status: STATUS_OPTIONS.find((o) => o.value === r!.status)?.value ?? "",
    });
  }
  return out.slice(0, MAX_PRESETS);
}

/** Adds a preset; one with the same name (in any case) is replaced where it stands. */
export function savePreset(list: CensusPreset[], preset: CensusPreset): CensusPreset[] {
  const p = { ...preset, name: preset.name.trim() };
  if (!p.name) return list;
  const i = list.findIndex((x) => x.name.toLowerCase() === p.name.toLowerCase());
  return i >= 0 ? list.map((x, j) => (j === i ? p : x)) : [p, ...list].slice(0, MAX_PRESETS);
}

export const presetsStore = createLocalStore("spehr.censusPresets", parsePresets);
