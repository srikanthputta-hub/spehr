import { describe, expect, it } from "vitest";
import {
  irishHour,
  isSweepSlot,
  shouldRun,
} from "../../supabase/functions/_shared/terminologist-schedule";

const utc = (iso: string) => new Date(iso);

describe("Auto Terminologist sweep schedule (06:00 and 18:00 Irish time)", () => {
  it("winter: Irish time is UTC, so 06:00 and 18:00 UTC are the slots", () => {
    expect(irishHour(utc("2026-12-08T06:00:00Z"))).toBe(6);
    expect(isSweepSlot(utc("2026-12-08T06:00:00Z"))).toBe(true);
    expect(isSweepSlot(utc("2026-12-08T18:00:00Z"))).toBe(true);
    expect(isSweepSlot(utc("2026-12-08T05:00:00Z"))).toBe(false);
    expect(isSweepSlot(utc("2026-12-08T17:00:00Z"))).toBe(false);
  });

  it("summer: Irish time is UTC+1, so 05:00 and 17:00 UTC are the slots", () => {
    expect(irishHour(utc("2026-07-08T05:00:00Z"))).toBe(6);
    expect(isSweepSlot(utc("2026-07-08T05:00:00Z"))).toBe(true);
    expect(isSweepSlot(utc("2026-07-08T17:00:00Z"))).toBe(true);
    expect(isSweepSlot(utc("2026-07-08T06:00:00Z"))).toBe(false);
    expect(isSweepSlot(utc("2026-07-08T18:00:00Z"))).toBe(false);
  });

  it("each day exactly one of the two UTC firings per slot passes, across the clock changes", () => {
    for (const day of [
      "2026-03-28",
      "2026-03-29",
      "2026-03-30",
      "2026-10-24",
      "2026-10-25",
      "2026-10-26",
      "2026-12-08",
      "2026-07-08",
    ]) {
      for (const [a, b] of [
        [5, 6],
        [17, 18],
      ]) {
        const passes = [a, b].filter((h) =>
          isSweepSlot(utc(`${day}T${String(h).padStart(2, "0")}:00:00Z`)),
        ).length;
        expect(passes, `${day} ${a}/${b}`).toBe(1);
      }
    }
  });

  it("a scheduled call outside its slot is skipped; a manual call always runs", () => {
    expect(shouldRun({ scheduled: true }, utc("2026-12-08T05:00:00Z"))).toBe(false);
    expect(shouldRun({ scheduled: true }, utc("2026-12-08T06:00:00Z"))).toBe(true);
    expect(shouldRun({}, utc("2026-12-08T11:00:00Z"))).toBe(true);
    expect(shouldRun(null, utc("2026-12-08T11:00:00Z"))).toBe(true);
  });
});
