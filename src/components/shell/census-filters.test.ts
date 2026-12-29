import { describe, expect, it } from "vitest";
import {
  NO_FILTER,
  departmentOptions,
  matchesCensusFilter,
  parsePresets,
  savePreset,
  type CensusFilterRow,
  type CensusPreset,
} from "./census-filters";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const row: CensusFilterRow = {
  department: "Cardiology",
  acuity: "warning",
  safetyAlert: false,
  unreadLabs: null,
  admittedAt: "2026-12-22T01:00:00Z",
  codeStatus: "Full Code",
};
const matches = (f: Partial<typeof NO_FILTER>, r: Partial<CensusFilterRow> = {}) =>
  matchesCensusFilter({ ...row, ...r }, { ...NO_FILTER, ...f }, NOW);

describe("census filters", () => {
  it("shows everyone without a filter and combines the ones that are set", () => {
    expect(matches({})).toBe(true);
    expect(matches({ department: "Cardiology", acuity: "warning" })).toBe(true);
    expect(matches({ department: "Cardiology", acuity: "critical" })).toBe(false);
  });

  it("lists patients without a department as Unassigned, not nowhere", () => {
    expect(matches({ department: "Unassigned" }, { department: null })).toBe(true);
    expect(departmentOptions([{ department: null }, row, row], "Oncology")).toEqual([
      "Cardiology",
      "Oncology",
      "Unassigned",
    ]);
  });

  it("reads each status", () => {
    expect(matches({ status: "safety" }, { safetyAlert: true })).toBe(true);
    expect(matches({ status: "labs" })).toBe(false);
    expect(matches({ status: "new" })).toBe(true);
    expect(matches({ status: "new" }, { admittedAt: "2026-12-20T01:00:00Z" })).toBe(false);
    expect(matches({ status: "new" }, { admittedAt: null })).toBe(false);
    expect(matches({ status: "limited" })).toBe(false);
    for (const codeStatus of ["DNR", "DNR/DNI", "Ask family"])
      expect(matches({ status: "limited" }, { codeStatus })).toBe(true);
    expect(matches({ status: "limited" }, { codeStatus: null })).toBe(false);
  });
});

describe("saved filters", () => {
  const preset: CensusPreset = {
    ...NO_FILTER,
    name: "Sick hearts",
    facility: "Memorial Hospital",
    acuity: "critical",
  };

  it("replaces one of the same name instead of adding a second", () => {
    const list = savePreset([preset], { ...preset, name: " sick HEARTS ", acuity: "warning" });
    expect(list).toHaveLength(1);
    expect(list[0].acuity).toBe("warning");
    expect(savePreset([], { ...preset, name: "  " })).toEqual([]);
  });

  it("drops stored rows it cannot use", () => {
    expect(
      parsePresets([preset, { ...preset, name: "x", facility: "Nowhere" }, { name: "" }, null]),
    ).toEqual([preset]);
    expect(parsePresets([{ ...preset, acuity: "bogus" }])[0].acuity).toBe("");
  });
});
