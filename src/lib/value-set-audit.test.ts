import { describe, expect, it } from "vitest";
import { evidenceLine, toWireList } from "./value-set-audit";

const row = (over: Partial<Parameters<typeof toWireList>[0][number]>) => ({
  id: "1",
  kind: "code_wiring",
  value_set_name: "X",
  headline: "H",
  detail: null,
  suggested_action: null,
  evidence: {},
  source: "Auto Terminologist",
  priority: 50,
  status: "open",
  ...over,
});

describe("toWireList", () => {
  it("keeps open findings only, highest priority first, ties by headline", () => {
    const out = toWireList([
      row({ id: "a", headline: "B low", priority: 30 }),
      row({ id: "b", headline: "A high", priority: 90 }),
      row({ id: "c", headline: "Closed", priority: 99, status: "done" }),
      row({ id: "d", headline: "A low", priority: 30 }),
    ]);
    expect(out.map((f) => f.id)).toEqual(["b", "d", "a"]);
  });
  it("treats missing evidence as empty", () => {
    expect(toWireList([row({ evidence: null })])[0].evidence).toEqual({});
  });
});

describe("evidenceLine", () => {
  it("joins counts", () => {
    expect(evidenceLine({ conditions: 39, "lab orders": 4 })).toBe(
      "conditions: 39 · lab orders: 4",
    );
  });
  it("is empty without evidence", () => {
    expect(evidenceLine({})).toBe("");
  });
});
