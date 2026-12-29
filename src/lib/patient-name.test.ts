import { describe, expect, it } from "vitest";
import { listName } from "@/lib/patient-name";

describe("listName", () => {
  it("puts the family name first", () => {
    expect(listName({ first_name: "Julia", last_name: "Anderson" })).toBe("Anderson, Julia");
  });
  it("leaves no stray comma when a part is missing", () => {
    expect(listName({ first_name: " Julia ", last_name: "" })).toBe("Julia");
    expect(listName({ first_name: null, last_name: "Anderson" })).toBe("Anderson");
    expect(listName(null)).toBe("Unknown patient");
    expect(listName({}, "—")).toBe("—");
  });
});
