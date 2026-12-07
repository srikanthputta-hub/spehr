import { describe, expect, it } from "vitest";
import { CONDITION_FLAGS, conditionFlagsFor, type FlagSet } from "@/lib/condition-flags";

const sets: FlagSet[] = [
  { valueSet: "Hypertension", codes: new Set(["38341003", "443482000"]) },
  { valueSet: "Atrial Fibrillation", codes: new Set(["49436004"]) },
  { valueSet: "COPD", codes: new Set(["13645005", "195951007"]) },
];

describe("condition flags from published value sets", () => {
  it("flags a patient whose code is in a set, and names the matching code", () => {
    const f = conditionFlagsFor(["443482000", "999"], sets);
    expect(f.map((x) => x.label)).toEqual(["HTN"]);
    expect(f[0].matched).toBe("443482000");
  });

  it("flags several conditions in a stable order and ignores blanks", () => {
    const f = conditionFlagsFor([" 195951007 ", "", "49436004", "38341003"], sets);
    expect(f.map((x) => x.label)).toEqual(["HTN", "COPD", "AF"]);
  });

  it("flags nothing when no code matches or a set is not loaded", () => {
    expect(conditionFlagsFor(["1"], sets)).toEqual([]);
    expect(conditionFlagsFor(["13645005"], [])).toEqual([]);
  });

  it("every flag has a distinct label", () => {
    expect(new Set(CONDITION_FLAGS.map((f) => f.label)).size).toBe(CONDITION_FLAGS.length);
  });
});
