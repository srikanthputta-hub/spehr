import { describe, expect, it } from "vitest";
import { listName, listNameOf } from "@/lib/patient-name";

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

describe("listNameOf", () => {
  it("turns a full name round at its first word", () => {
    expect(listNameOf("Julia Anderson")).toBe("Anderson, Julia");
    expect(listNameOf(" Rosa  van der Berg ")).toBe("van der Berg, Rosa");
    expect(listNameOf("Cher")).toBe("Cher");
    expect(listNameOf(null, "—")).toBe("—");
  });
});
