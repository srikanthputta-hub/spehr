import { describe, expect, it } from "vitest";
import { isToday, utcDay, utcDayRange } from "@/lib/utc-day";

const now = new Date("2026-12-22T01:00:00Z");

describe("today is the UTC day", () => {
  it("whatever offset the time is written in", () => {
    expect(isToday("2026-12-21T23:59:59Z", now)).toBe(false);
    expect(isToday("2026-12-21T20:30:00-05:00", now)).toBe(true);
    expect(isToday(null, now)).toBe(false);
    expect(isToday("not a time", now)).toBe(false);
    expect(utcDay("not a time")).toBe("");
  });

  it("gives the bounds of the day for a query", () => {
    expect(utcDayRange(now)).toEqual({
      start: "2026-12-22T00:00:00.000Z",
      end: "2026-12-23T00:00:00.000Z",
    });
  });
});
