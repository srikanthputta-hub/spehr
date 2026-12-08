/**
 * Use-first: a value set is authored to be used in spehr, not to fill the library. A verified packet that nothing waits
 * for is not work for the author; it is held with a plain reason.
 */
import { describe, expect, it, vi } from "vitest";
import {
  attentionReason,
  hasSingleOperatorNote,
  isToAuthor,
  isWaitingForUse,
  needsAttention,
  normalizePacket,
  packetHasUse,
  toAuthor,
  transitionBlockers,
  type VsacPacket,
} from "./vsac-packets";
import { packetHasUse as engineHasUse } from "../../supabase/functions/_shared/auto-terminologist-cycle";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(), from: () => ({}) },
}));

function packet(over: Partial<VsacPacket> = {}): VsacPacket {
  return normalizePacket({
    id: "p1",
    slug: "weariness",
    source: "auto",
    status: "ready_to_author",
    verification_status: "passed",
    title: "Weariness",
    consumer_ref: {},
    clinical_questions: [],
    ...over,
  } as never);
}

describe("a value set needs a use", () => {
  it("has a use when a consumer waits for it or it revises an existing set", () => {
    expect(packetHasUse({ consumer_ref: {} })).toBe(false);
    expect(packetHasUse({ consumer_ref: { dependency_ids: [] } })).toBe(false);
    expect(packetHasUse({ consumer_ref: { dependency_ids: ["d1"] } })).toBe(true);
    expect(
      packetHasUse({
        consumer_ref: { revises: { oid: "1.2.3", name: "X", source: "library", add_codes: [] } },
      }),
    ).toBe(true);
  });

  it("the engine and the dashboard agree", () => {
    for (const ref of [
      {},
      { dependency_ids: [] },
      { dependency_ids: ["d"] },
      { revises: { oid: "1" } },
    ]) {
      expect(engineHasUse(ref)).toBe(packetHasUse({ consumer_ref: ref as never }));
    }
  });

  it("a verified, ready packet nothing waits for is held, not offered to the author", () => {
    const idle = packet();
    expect(isToAuthor(idle)).toBe(false);
    expect(isWaitingForUse(idle)).toBe(true);
    expect(toAuthor([idle])).toEqual([]);
    expect(needsAttention([idle])).toHaveLength(1);
    const why = attentionReason(idle);
    expect(why.headline).toMatch(/nothing in spehr will use/i);
    expect(why.details.join(" ")).toContain('"Weariness"');
  });

  it("the same packet with a waiting consumer is work to do", () => {
    const used = packet({ consumer_ref: { dependency_ids: ["d1"] } });
    expect(isToAuthor(used)).toBe(true);
    expect(isWaitingForUse(used)).toBe(false);
    expect(toAuthor([used])).toHaveLength(1);
  });
});

describe("single-operator exception (test phase)", () => {
  const base = {
    status: "submitted_for_steward" as const,
    clinical_questions: [],
    vsac_oid: "2.16.840.1.113762.1.4.1300.53",
    vsac_steward: "A. Person",
    authored_by: "a. person",
    custom_value_set_id: null,
    bound_dependency_ids: [],
    notes: null,
    verification_status: "passed" as const,
  };

  it("blocks the same name for author and steward", () => {
    expect(transitionBlockers(base, "published").join(" ")).toMatch(/same name/);
  });

  it("allows it when the packet or the status note records a single operator", () => {
    expect(
      transitionBlockers(base, "published", "single operator: one person runs this test system"),
    ).toEqual([]);
    expect(
      transitionBlockers({ ...base, notes: "x\nsingle operator: test phase" }, "published"),
    ).toEqual([]);
    expect(hasSingleOperatorNote("single operator:")).toBe(false);
    expect(hasSingleOperatorNote("note\nSingle operator: test phase")).toBe(true);
  });

  it("different people never need the exception", () => {
    expect(transitionBlockers({ ...base, authored_by: "B. Other" }, "published")).toEqual([]);
  });
});
