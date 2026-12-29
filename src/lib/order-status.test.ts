import { describe, expect, it } from "vitest";
import {
  LAB_STATUSES,
  MED_STATUSES,
  RAD_STATUSES,
  canVerify,
  labOrderState,
  medOrderState,
  medStatusLabel,
  radOrderState,
} from "@/lib/order-status";

describe("order statuses", () => {
  it("puts each status in one group only", () => {
    for (const groups of [MED_STATUSES, LAB_STATUSES, RAD_STATUSES]) {
      const all = Object.values(groups).flat();
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it("lets only an order that waits for verification be decided", () => {
    for (const s of MED_STATUSES.waiting) expect(canVerify(s), s).toBe(true);
    const { waiting: _, ...others } = MED_STATUSES;
    for (const s of [...Object.values(others).flat(), "Cancelled", "", null, undefined])
      expect(canVerify(s), String(s)).toBe(false);
  });

  it("reads any spelling, and leaves an unknown status unknown", () => {
    expect(medOrderState(" held_safety_review ")).toBe("held");
    expect(medOrderState("REJECTED_SAFETY_ALERT")).toBe("rejected");
    expect(medOrderState("Cancelled")).toBeNull();
    expect(labOrderState("processing")).toBe("active");
    expect(labOrderState("Pending Collection")).toBe("waiting");
    expect(radOrderState("reported")).toBe("resulted");
  });

  it("says a status in words", () => {
    expect(medStatusLabel("HELD_SAFETY_REVIEW")).toBe("On hold for safety review");
    expect(medStatusLabel("Cancelled")).toBe("Cancelled");
    expect(medStatusLabel(null)).toBe("Not recorded");
  });
});
