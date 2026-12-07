import { describe, expect, it } from "vitest";
import {
  CONSULT_SET,
  ISOLATION_SET,
  attributesFor,
  withAttributes,
} from "@/lib/value-set-attributes";

describe("attributes beside a VSAC value set", () => {
  it("gives the precaution type for an isolation diagnosis and the specialty for a consult trigger", () => {
    expect(attributesFor(ISOLATION_SET, "56717001").precaution_type).toBe("Airborne");
    expect(attributesFor(ISOLATION_SET, "266096002").precaution_type).toBe("Contact");
    expect(attributesFor(CONSULT_SET, "422504002").recommended_specialty).toBe("Neurology");
  });

  it("knows nothing about a code it was not told about", () => {
    expect(attributesFor(ISOLATION_SET, "999")).toEqual({});
    expect(attributesFor("Some other set", "56717001")).toEqual({});
  });

  it("fills in what the set lacks and never overrides what the set carries", () => {
    expect(withAttributes(ISOLATION_SET, { code: "56717001" }).precaution_type).toBe("Airborne");
    expect(
      withAttributes(ISOLATION_SET, { code: "56717001", precaution_type: "Droplet" } as {
        code: string;
        precaution_type?: string;
      }).precaution_type,
    ).toBe("Droplet");
    expect(
      withAttributes(ISOLATION_SET, { code: "56717001", precaution_type: "" } as {
        code: string;
        precaution_type?: string;
      }).precaution_type,
    ).toBe("Airborne");
  });
});
