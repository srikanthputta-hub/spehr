import { describe, expect, it } from "vitest";
import { groupConsumers, usageRows, usageSummary } from "@/lib/value-set-usage";

const sets = [
  { id: "a", name: "Anticoagulants", oid: null, codeCount: 30 },
  { id: "b", name: "Chest pain", oid: null, codeCount: 134 },
  { id: "c", name: "Hypertension", oid: null, codeCount: 133 },
];

describe("value set usage", () => {
  it("marks a set in use when any consumer is bound to it, idle sets first", () => {
    const rows = usageRows(sets, [
      { value_set_id: "a", consumer: "Safety Alerts Engine" },
      { value_set_id: "a", consumer: "Safety Alerts Engine" },
      { value_set_id: "c", consumer: "Patient Condition Flags" },
      { value_set_id: null, consumer: "Waiting for a set" },
    ]);
    expect(rows.map((r) => [r.name, r.inUse])).toEqual([
      ["Chest pain", false],
      ["Anticoagulants", true],
      ["Hypertension", true],
    ]);
    expect(rows.find((r) => r.id === "a")?.consumers).toEqual(["Safety Alerts Engine"]);
  });

  it("names a consumer once, with the number of its bindings", () => {
    expect(
      groupConsumers([
        "Patient Condition Flags",
        "Safety Alerts Engine",
        "Safety Alerts Engine · Drug-Allergy",
      ]),
    ).toEqual([
      { name: "Patient Condition Flags", count: 1 },
      { name: "Safety Alerts Engine", count: 2 },
    ]);
  });

  it("summarises", () => {
    expect(usageSummary(usageRows(sets, [{ value_set_id: "a", consumer: "x" }]))).toEqual({
      total: 3,
      inUse: 1,
      idle: 2,
    });
  });
});
