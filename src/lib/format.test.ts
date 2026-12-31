import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatMoney, formatTime } from "@/lib/format";

describe("format", () => {
  it("writes one date format, in UTC", () => {
    expect(formatDate("2026-12-22T14:05:09Z")).toBe("22 Dec 2026");
    expect(formatDate("2026-12-22T23:30:00-05:00")).toBe("23 Dec 2026");
    expect(formatDate(Date.UTC(2026, 0, 3))).toBe("03 Jan 2026");
  });

  it("never shifts a date of birth", () => {
    expect(formatDate("1959-03-14")).toBe("14 Mar 1959");
    expect(formatDate("1959-03-14", { zone: "local" })).toBe("14 Mar 1959");
  });

  it("labels every time with its zone", () => {
    expect(formatTime("2026-12-22T14:05:09Z")).toBe("14:05 UTC");
    expect(formatTime("2026-12-22T14:05:09Z", { seconds: true })).toBe("14:05:09 UTC");
    expect(formatTime("2026-12-22T14:05:09Z", { zone: "local" })).toMatch(/^\d\d:\d\d \S+/);
    expect(formatDateTime("2026-12-22T14:05:09Z")).toBe("22 Dec 2026, 14:05 UTC");
  });

  it("writes one money format", () => {
    expect(formatMoney(1296.75)).toBe("$1,296.75");
    expect(formatMoney("1068.90")).toBe("$1,068.90");
    expect(formatMoney(-5)).toBe("-$5.00");
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(10, "EUR")).toBe("€10.00");
    expect(formatMoney(10, "not-a-currency")).toBe("not-a-currency 10.00");
  });

  it("shows a dash for missing or unreadable values", () => {
    for (const v of [null, undefined, "", "soon"]) {
      expect(formatDate(v)).toBe("—");
      expect(formatTime(v)).toBe("—");
      expect(formatDateTime(v)).toBe("—");
      expect(formatMoney(v)).toBe("—");
    }
  });
});
