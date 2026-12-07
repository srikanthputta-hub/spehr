import { describe, expect, it } from "vitest";
import { markSynthetic } from "@/lib/fhir-bundle";
import { SYNTHETIC_FOOTER } from "@/components/PrintFrame";

type R = {
  resourceType: string;
  meta?: { tag?: Array<{ system?: string; code?: string }> };
  [k: string]: unknown;
};

describe("synthetic marking of exports", () => {
  it("tags an exported FHIR resource as test data, once", () => {
    const once = markSynthetic<R>({ resourceType: "Bundle", type: "transaction", entry: [] });
    expect(once.meta?.tag?.[0].code).toBe("HTEST");
    const twice = markSynthetic(once);
    expect(twice.meta?.tag?.filter((t) => t.code === "HTEST")).toHaveLength(1);
  });

  it("keeps existing tags and leaves non-resources alone", () => {
    const r = markSynthetic({
      resourceType: "Patient",
      meta: { tag: [{ system: "x", code: "y" }] },
    });
    expect(r.meta?.tag?.map((t) => t.code)).toEqual(["y", "HTEST"]);
    expect(markSynthetic("text")).toBe("text");
    expect(markSynthetic(null)).toBeNull();
  });

  it("words the printed footer plainly", () => {
    expect(SYNTHETIC_FOOTER).toMatch(/synthetic/i);
  });
});
