import { describe, expect, it } from "vitest";
import { admittedToday, arrivalsToday, bedTally, dischargedToday } from "@/lib/desk-summary";

const now = new Date("2026-12-22T14:00:00Z");
const p = (mrn: string, admission_time: string, discharge_time: string | null = null) => ({
  mrn,
  name: mrn,
  status: null,
  admission_time,
  discharge_time,
});

describe("admissions desk", () => {
  it("counts each bed once", () => {
    expect(
      bedTally(["Available", "Occupied", "Cleaning", "Disinfecting", "Making Bed", null]),
    ).toEqual({ total: 6, available: 1, occupied: 1, turnover: 4 });
  });

  it("uses the UTC day", () => {
    const rows = [
      p("a", "2026-12-22T00:01:00Z"),
      p("b", "2026-12-21T23:59:00Z", "2026-12-22T09:00:00Z"),
    ];
    expect(admittedToday(rows, now).map((r) => r.mrn)).toEqual(["a"]);
    expect(dischargedToday(rows, now).map((r) => r.mrn)).toEqual(["b"]);
  });

  it("lists today's open appointments, earliest first", () => {
    const a = (start_time: string, status = "booked") => ({ start_time, status });
    expect(
      arrivalsToday(
        [
          a("2026-12-22T16:00:00Z"),
          a("2026-12-22T09:00:00Z", "arrived"),
          a("2026-12-22T10:00:00Z", "cancelled"),
          a("2026-12-23T09:00:00Z"),
        ],
        now,
      ).map((r) => r.start_time),
    ).toEqual(["2026-12-22T09:00:00Z", "2026-12-22T16:00:00Z"]);
  });
});
