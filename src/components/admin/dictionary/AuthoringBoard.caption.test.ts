import { describe, expect, it, vi } from "vitest";
import { normalizePacket } from "@/lib/vsac-packets";
import { captionFor } from "./AuthoringBoard";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(), from: () => ({}) },
}));

const packet = (over: object) =>
  normalizePacket({ id: "p", slug: "x", title: "T", ...over } as never);

describe("To-author row caption", () => {
  it("says who needs a requirement brief instead of '0 codes'", () => {
    const p = packet({
      code_system: "SNOMED CT",
      consumer_ref: {
        requirement: {
          dependency_id: "d",
          consumer: "Auto Admin — Isolation/Status Flags",
          required: true,
        },
      },
    });
    expect(captionFor(p)).toBe(
      "Needed by Auto Admin — Isolation/Status Flags · required · likely SNOMED CT",
    );
  });

  it("drops the vocabulary when there is no hint, and shows optional", () => {
    const p = packet({
      consumer_ref: {
        requirement: {
          dependency_id: "d",
          consumer: "Safety Alerts Engine · Drug-Allergy",
          required: false,
        },
      },
    });
    expect(captionFor(p)).toBe("Needed by Safety Alerts Engine · Drug-Allergy · optional");
  });

  it("keeps the code count for an ordinary packet", () => {
    expect(
      captionFor(
        packet({ code_system: "RxNorm", codes: [{ code: "1", display: "a", validated: true }] }),
      ),
    ).toBe("RxNorm · 1 code");
  });
});
