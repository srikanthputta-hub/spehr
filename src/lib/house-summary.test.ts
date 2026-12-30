import { describe, expect, it } from "vitest";
import { departmentRows, houseTotal, type HousePatient } from "./house-summary";

const now = new Date("2026-12-21T22:34:00Z");
const patient = (mrn: string, department: string | null, leaves: string | null = null) =>
  ({ mrn, assigned_department: department, target_discharge_at: leaves }) satisfies HousePatient;
const house = [
  patient("A", " "),
  patient("B", null),
  patient("C", "Surgery", "2026-12-21T23:59:00Z"),
  ...["D", "E", "F", "G", "H", "I"].map((m) => patient(m, "Medicine", "2026-12-22T00:00:00Z")),
  patient("J", "Cardiology", "2026-12-20T10:00:00Z"),
];

describe("departmentRows", () => {
  const rows = departmentRows(house, { C: "Contact" }, new Set(["J"]), now);

  it("puts the fullest first and patients without a department last", () => {
    expect(rows.map((r) => [r.department, r.patients])).toEqual([
      ["Medicine", 6],
      ["Cardiology", 1],
      ["Surgery", 1],
      ["Not assigned", 2],
    ]);
  });

  it("counts discharges planned before midnight UTC, late ones included", () => {
    expect(rows.map((r) => r.leaving)).toEqual([0, 1, 1, 0]);
  });

  it("adds up the house, with the nurses of each department", () => {
    expect(houseTotal(rows)).toMatchObject({
      patients: 10,
      isolation: 1,
      leaving: 2,
      transfers: 1,
      nurses: 5,
    });
  });

  it("keeps what is not known unknown", () => {
    const total = houseTotal(departmentRows(house, null, null, now));
    expect(total.isolation).toBeNull();
    expect(total.transfers).toBeNull();
  });
});
