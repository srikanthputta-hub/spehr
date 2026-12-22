import type { FacilityStats } from "./selectors";
import { facilityLevel, LEVEL_LABEL } from "./thresholds";
import { money, type TableData } from "./export";
import { pct } from "./format";

const HEAD = [
  "Facility",
  "Status",
  "Occupancy",
  "Patients in beds",
  "Admissions",
  "Discharges",
  "Average stay",
  "Past target discharge",
  "Billed",
  "Per invoice",
  "Unspecified diagnosis",
];

/** Most patients past target first. */
export const byLateShare = (stats: FacilityStats[]) =>
  [...stats].sort((a, b) => b.lateShare - a.lateShare);

export const scorecardTable = (stats: FacilityStats[]): TableData => ({
  head: HEAD.map((h) =>
    h === "Average stay"
      ? "Average stay (hours)"
      : h === "Billed" || h === "Per invoice"
        ? `${h} (USD)`
        : h,
  ),
  rows: byLateShare(stats).map((s) => [
    s.name,
    LEVEL_LABEL[facilityLevel(s)],
    pct(s.census, s.beds),
    `${s.census} of ${s.beds}`,
    s.admissions,
    s.discharges,
    s.avgStay === null ? "n/a" : s.avgStay.toFixed(1),
    `${s.late} of ${s.census}`,
    money(s.billed),
    s.invoices ? money(s.billed / s.invoices) : "n/a",
    pct(s.r69, s.invoices),
  ]),
});
