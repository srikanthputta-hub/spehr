/**
 * Use-first: a value set is authored to be used in spehr, not to fill the library. A verified packet that nothing waits
 * for is not work for the author; it is held with a plain reason.
 */
import { describe, expect, it, vi } from "vitest";
import {
  attentionReason,
  isToAuthor,
  isWaitingForUse,
  needsAttention,
  normalizePacket,
  packetHasUse,
  toAuthor,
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
