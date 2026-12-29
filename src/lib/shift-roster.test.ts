import { describe, expect, it } from "vitest";
import { FACILITIES, STAFF_BY_FACILITY } from "@/lib/facility-context";
import { STAFF_ROLES, buildRoster } from "@/lib/shift-roster";

describe("the shift roster", () => {
  it.each([...FACILITIES])("puts nobody on two shifts at %s", (facility) => {
    const roster = buildRoster(facility);
    const people = STAFF_ROLES.flatMap((r) => roster[r]).map((n) =>
      n.replace(/^Dr\.?\s+/, "").replace(/,.*$/, ""),
    );
    expect(new Set(people).size).toBe(people.length);
    for (const r of STAFF_ROLES) expect(roster[r][0]).toBe(STAFF_BY_FACILITY[facility][r].name);
    expect(buildRoster(facility)).toEqual(roster);
  });
});
