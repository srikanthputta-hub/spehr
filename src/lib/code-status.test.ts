import { describe, expect, it } from "vitest";
import { codeStatus } from "@/lib/code-status";

describe("code status", () => {
  it("shows a limit as it was written", () => {
    for (const v of ["DNR", "DNI", "DNR/DNI", "Comfort care", "Full Code, no intubation"])
      expect(codeStatus(v)).toEqual({ state: "limited", text: v, alert: true });
  });
  it("never reads an unknown value as Full Code", () => {
    expect(codeStatus("See form 12")).toEqual({
      state: "unknown",
      text: "See form 12",
      alert: true,
    });
    expect(codeStatus("not full code").state).toBe("unknown");
  });
  it("keeps a recorded full code apart from nothing recorded", () => {
    expect(codeStatus("Full Code")).toEqual({ state: "full", text: "Full Code", alert: false });
    for (const v of [null, undefined, "  ", "—"])
      expect(codeStatus(v)).toEqual({ state: "missing", text: "Not recorded", alert: false });
  });
});
