import { describe, expect, it } from "vitest";
import {
  diffEntries,
  labFlagAndRange,
  withLabResult,
} from "../../supabase/functions/_shared/fhir-push-diff";

const entry = (url: string, v: unknown) => ({ request: { url }, resource: { url, v } });

describe("sending only what changed", () => {
  const chart = [entry("Patient/1", "a"), entry("Observation/2", 1), entry("Condition/3", "x")];

  it("sends everything the first time and nothing when nothing changed", () => {
    const first = diffEntries(chart, undefined);
    expect(first.changed).toHaveLength(3);
    expect(diffEntries(chart, first.hashes).changed).toEqual([]);
  });

  it("sends only the changed and the new resources", () => {
    const { hashes } = diffEntries(chart, null);
    const next = [chart[0], entry("Observation/2", 2), chart[2], entry("Condition/4", "y")];
    expect(diffEntries(next, hashes).changed.map((e) => e.request.url)).toEqual([
      "Observation/2",
      "Condition/4",
    ]);
  });

  it("keeps the last of two rows that share an id", () => {
    const { changed } = diffEntries([entry("A/1", "old"), entry("A/1", "new")], {});
    expect(changed).toEqual([entry("A/1", "new")]);
  });

  it("sends the whole chart again after a failure cleared the record", () => {
    expect(diffEntries(chart, {}).changed).toHaveLength(3);
  });
});

describe("lab values", () => {
  const results = [
    {
      test_name: "Arterial pO2",
      result_value: "43",
      unit: "mmHg",
      flag: "CRITICAL",
      reference_range: "80–100",
    },
  ];

  it("takes the value from the result row, not the first digit of the sentence", () => {
    const order = { test_type: "Arterial pO2", result_value: "Arterial pO2: 43 mmHg [CRITICAL]" };
    expect(withLabResult(order, results)).toMatchObject({ result_value: "43", flag: "CRITICAL" });
  });

  it("leaves an order without a result row alone", () => {
    const order = { test_type: "Sodium", result_value: null };
    expect(withLabResult(order, results)).toBe(order);
  });

  it("writes the lab's own word and a text range", () => {
    const f = (flag: string) => labFlagAndRange({ flag }).interpretation?.[0].coding[0].code;
    expect([f("HIGH"), f("LOW"), f("CRITICAL"), f("NORMAL")]).toEqual(["H", "L", "A", "N"]);
    expect(labFlagAndRange(results[0]).referenceRange).toEqual([{ text: "80–100" }]);
    expect(labFlagAndRange({})).toEqual({});
  });
});
