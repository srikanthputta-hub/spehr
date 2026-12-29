import { describe, expect, it } from "vitest";
import { bannerAgeSex } from "@/lib/patient-banner";

describe("patient banner", () => {
  it("writes age and sex", () => {
    expect(bannerAgeSex(67, "female")).toBe("67 F");
    expect(bannerAgeSex(54, "M")).toBe("54 M");
    expect(bannerAgeSex(null, null)).toBe("age — sex —");
  });
});
