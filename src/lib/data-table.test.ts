import { describe, expect, it } from "vitest";
import {
  NO_PREFS,
  csvCell,
  filterRows,
  nextSort,
  parsePrefs,
  sortRows,
  toCsv,
} from "@/lib/data-table";

describe("sorting", () => {
  const sorted = (v: (string | number | null)[], d: "asc" | "desc") => sortRows(v, (x) => x, d);

  it("orders numbers by size and text naturally", () => {
    expect(sorted([10, 9, 100], "asc")).toEqual([9, 10, 100]);
    expect(sorted(["Room 10", "room 9"], "asc")).toEqual(["room 9", "Room 10"]);
  });

  it("keeps missing values last in both directions", () => {
    expect(sorted([null, 2, 1], "asc")).toEqual([1, 2, null]);
    expect(sorted([null, 2, 1], "desc")).toEqual([2, 1, null]);
  });

  it("keeps the incoming order of equal rows and does not change the input", () => {
    const rows = [
      { id: 1, g: "b" },
      { id: 2, g: "a" },
      { id: 3, g: "b" },
    ];
    expect(sortRows(rows, (r) => r.g, "desc").map((r) => r.id)).toEqual([1, 3, 2]);
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it("steps through ascending, descending and unsorted", () => {
    const a = nextSort(null, "mrn");
    const b = nextSort(a, "mrn");
    expect([a?.direction, b?.direction, nextSort(b, "mrn")]).toEqual(["asc", "desc", null]);
    expect(nextSort(b, "name")).toEqual({ column: "name", direction: "asc" });
  });
});

it("filters on every word, across columns", () => {
  const rows = [
    { name: "Aoife Byrne", room: "101-A" },
    { name: "Marcus Byrne", room: "102-A" },
  ];
  const texts = [(r: (typeof rows)[0]) => r.name, (r: (typeof rows)[0]) => r.room];
  expect(filterRows(rows, texts, " byrne 102 ")).toEqual([rows[1]]);
  expect(filterRows(rows, texts, "  ")).toBe(rows);
});

describe("CSV", () => {
  it("quotes separators, quotes and line breaks", () => {
    expect(
      toCsv(
        ["A", "B"],
        [
          ['say "hi"', "x,y"],
          [null, 3],
        ],
      ),
    ).toBe('A,B\r\n"say ""hi""","x,y"\r\n,3');
  });

  it("does not let a cell run as a formula, and leaves negative numbers alone", () => {
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell(-5)).toBe("-5");
  });
});

it("ignores a damaged remembered layout", () => {
  expect(parsePrefs(null)).toEqual(NO_PREFS);
  expect(parsePrefs("{oops")).toEqual(NO_PREFS);
  expect(parsePrefs('{"density":"huge","hidden":[1,"mrn"],"widths":{"a":1,"b":120}}')).toEqual({
    density: undefined,
    hidden: ["mrn"],
    widths: { b: 120 },
  });
});
