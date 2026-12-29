import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatTime,
  formatCellTime,
  formatElapsed,
} from "@/lib/format";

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

describe("table cells", () => {
  const now = "2026-12-22T14:05:09Z";
  it("shows only what the reader cannot assume", () => {
    expect(formatCellTime("2026-12-22T00:01:00Z", now)).toBe("00:01");
    expect(formatCellTime("2026-12-21T23:59:00Z", now)).toBe("21 Dec 23:59");
    expect(formatCellTime("2025-12-22T14:05:00Z", now)).toBe("22 Dec 2025 14:05");
    expect(formatCellTime(null, now)).toBe("—");
  });
  it("shortens a length of stay", () => {
    expect(formatElapsed("2026-12-22T13:20:09Z", now)).toBe("45 min");
    expect(formatElapsed("2026-12-22T08:00:00Z", now)).toBe("6 h");
    expect(formatElapsed("2026-12-19T14:00:00Z", now)).toBe("3 d");
    expect(formatElapsed("2026-12-22T15:00:00Z", now)).toBe("0 min");
    expect(formatElapsed(undefined, now)).toBe("—");
  });
});
