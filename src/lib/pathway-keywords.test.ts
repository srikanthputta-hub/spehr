import { describe, expect, it } from "vitest";
import { mentionsHyperglycemicCrisis } from "./pathway-keywords";

describe("mentionsHyperglycemicCrisis", () => {
  it("matches how a hyperglycaemic crisis is written in the data, as well as DKA", () => {
    for (const dx of [
      "Hyperglycemic Crisis (Type 2 Diabetes)",
      "Hyperglycaemic crisis",
      "DKA",
      "Diabetic ketoacidosis",
      "Hyperosmolar hyperglycemic state",
      "Hyperosmolar non-ketotic coma",
    ])
      expect(mentionsHyperglycemicCrisis(dx), dx).toBe(true);
  });

  it("does not match other diagnoses or nothing", () => {
    for (const dx of [
      "Type 2 diabetes mellitus",
      "Hyperglycemia",
      "Severe Sepsis",
      "",
      null,
      undefined,
    ])
      expect(mentionsHyperglycemicCrisis(dx), String(dx)).toBe(false);
  });
});
