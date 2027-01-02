import { FACILITY_KEYS, type FacilityKey } from "@/lib/network-dashboard-search";
import { facilitySpecialty, SPECIALTY_SHORT } from "@/lib/facility-specialties";

export type FacilityInfo = {
  key: FacilityKey;
  /** facility_name in the database */
  name: string;
  short: string;
  /** What the facility specialises in, from the shared specialty registry. */
  specialty: string;
  specialtyShort: string;
  /** A facility keeps its colour on every page and under every filter. */
  color: string;
};

const NAMES: Record<FacilityKey, [string, string]> = {
  memorial: ["Memorial Hospital", "Memorial"],
  city: ["City General Infirmary", "City General"],
  jude: ["St. Jude Medical Center", "St. Jude"],
  county: ["County Health Pavilion", "County"],
  srik: ["Srik Health Clinic", "Srik Clinic"],
};

export const FACILITIES: FacilityInfo[] = FACILITY_KEYS.map((key) => ({
  key,
  name: NAMES[key][0],
  short: NAMES[key][1],
  specialty: facilitySpecialty(NAMES[key][0])?.label ?? "",
  specialtyShort: SPECIALTY_SHORT[facilitySpecialty(NAMES[key][0])?.key ?? ""] ?? "",
  color: `var(--nd-${key})`,
}));

export const NOT_RECORDED = "Not recorded";
/** The remainder of a most-ordered list, here and in nd_orders_cube. */
export const OTHER = "Other";
/** ICD-10 "Illness, unspecified". */
export const UNSPECIFIED_DX = "R69";

/** Buttons beside the page title and in the views menu. */
export const toolbarButton =
  "inline-flex h-8 flex-none items-center gap-1.5 whitespace-nowrap rounded-md border border-nd-line bg-nd-card px-2.5 text-[max(0.78125rem,11px)] font-medium hover:bg-nd-hover";
