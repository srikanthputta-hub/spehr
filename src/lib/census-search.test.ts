import { describe, expect, it } from "vitest";
import { matchesCensus } from "@/lib/census-search";

const row = [
  "Ann Lee",
  "MRN-676561",
  "101-A",
  "Sudden onset right-sided weakness",
  "Acute Ischemic Stroke",
];

describe("census search", () => {
  it("finds a patient by coded diagnosis when the complaint does not name it", () => {
    expect(matchesCensus(row, "stroke")).toBe(true);
    expect(matchesCensus(row, "weakness")).toBe(true);
  });
  it("needs every word", () => {
    expect(matchesCensus(row, "lee stroke")).toBe(true);
    expect(matchesCensus(row, "lee sepsis")).toBe(false);
  });
  it("matches everything for an empty query and copes with missing fields", () => {
    expect(matchesCensus(row, "  ")).toBe(true);
    expect(matchesCensus([null, undefined], "x")).toBe(false);
  });
});
