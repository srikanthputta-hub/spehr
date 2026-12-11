import { describe, expect, it } from "vitest";
import { buildRetirementProposals } from "./value-set-retirement";

const req = (id: string, target: string | null, createdAt: string) => ({
  id,
  requested_name: "x",
  justification: "Published 9 day(s) ago and unused.",
  created_at: createdAt,
  target_value_set_id: target,
});

describe("buildRetirementProposals", () => {
  const sets = [
    { id: "s1", name: "Chest pain", oid: "2.16.1", status: "published" },
    { id: "s2", name: "Fever", oid: null, status: "deprecated" },
  ];

  it("joins a proposal to its set and the consumers still bound to it", () => {
    const rows = buildRetirementProposals([req("r1", "s1", "2026-12-10")], sets, [
      { value_set_id: "s1", consumer: "Patient Condition Flags" },
      { value_set_id: "s1", consumer: "Patient Condition Flags" },
      { value_set_id: "s9", consumer: "Other" },
    ]);
    expect(rows).toEqual([
      {
        requestId: "r1",
        setId: "s1",
        name: "Chest pain",
        oid: "2.16.1",
        reason: "Published 9 day(s) ago and unused.",
        proposedAt: "2026-12-10",
        boundTo: ["Patient Condition Flags"],
      },
    ]);
  });

  it("drops proposals whose set is gone, has no target, or is no longer published", () => {
    const rows = buildRetirementProposals(
      [
        req("r1", "s2", "2026-12-10"),
        req("r2", "nope", "2026-12-10"),
        req("r3", null, "2026-12-10"),
      ],
      sets,
      [],
    );
    expect(rows).toEqual([]);
  });

  it("lists the oldest proposal first", () => {
    const rows = buildRetirementProposals(
      [req("late", "s1", "2026-12-11"), req("early", "s1", "2026-12-09")],
      sets,
      [],
    );
    expect(rows.map((r) => r.requestId)).toEqual(["early", "late"]);
  });
});
