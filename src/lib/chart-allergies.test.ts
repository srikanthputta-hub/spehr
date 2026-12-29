import { describe, expect, it } from "vitest";
import { chartAllergies } from "@/lib/chart-allergies";

describe("the three states of allergies on file", () => {
  it("nobody asked", () => {
    expect(chartAllergies([], null).state).toBe("not-recorded");
    expect(chartAllergies([], { allergies: null }).state).toBe("not-recorded");
    expect(chartAllergies([], { allergies: "Not recorded" }).state).not.toBe("none");
  });

  it("asked, and none", () => {
    expect(chartAllergies([], { allergies: "NKDA" }).state).toBe("none");
    expect(chartAllergies([{ substance: "NKDA", status: "active" }], null).state).toBe("none");
  });

  it("merges the table with the patient columns", () => {
    const a = chartAllergies([{ substance: "Penicillin", reaction: "Hives", status: "active" }], {
      allergies: "Penicillin (Hives); Sulfa",
      environmental_allergies: "Latex",
    });
    expect(a.state).toBe("recorded");
    expect(a.items.map((i) => i.substance)).toEqual(["Penicillin", "Sulfa", "Latex"]);
  });

  it("leaves out a withdrawn row, and keeps one without a status", () => {
    expect(chartAllergies([{ substance: "Codeine", status: "inactive" }], null).state).toBe(
      "not-recorded",
    );
    expect(chartAllergies([{ substance: "Codeine", status: null }], null).state).toBe("recorded");
  });
});
