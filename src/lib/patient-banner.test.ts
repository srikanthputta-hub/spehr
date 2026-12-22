import { describe, expect, it } from "vitest";
import { bannerAgeSex, bannerAllergies, bannerCodeStatus } from "@/lib/patient-banner";

describe("patient banner", () => {
  it("shows recorded allergies, drug first", () => {
    expect(bannerAllergies("Penicillin (Anaphylaxis)")).toEqual({
      text: "Penicillin (Anaphylaxis)",
      tone: "alert",
    });
    expect(bannerAllergies("Penicillin (Hives)", "Latex").text).toBe("Penicillin (Hives), Latex");
    expect(bannerAllergies("NKDA", "Latex")).toEqual({ text: "Latex", tone: "alert" });
  });

  it("does not call an empty field 'no allergies'", () => {
    expect(bannerAllergies("NKDA").tone).toBe("clear");
    expect(bannerAllergies("No known drug allergies", "None").tone).toBe("clear");
    expect(bannerAllergies(null)).toEqual({ text: "Not recorded", tone: "unknown" });
    expect(bannerAllergies("  ", "").tone).toBe("unknown");
  });

  it("flags only a limit on resuscitation", () => {
    expect(bannerCodeStatus("Full Code")).toEqual({ text: "Full Code", limited: false });
    expect(bannerCodeStatus("DNR/DNI").limited).toBe(true);
    expect(bannerCodeStatus("Comfort care").limited).toBe(true);
    expect(bannerCodeStatus(null)).toEqual({ text: "Not recorded", limited: false });
  });

  it("writes age and sex", () => {
    expect(bannerAgeSex(67, "female")).toBe("67 F");
    expect(bannerAgeSex(54, "M")).toBe("54 M");
    expect(bannerAgeSex(null, null)).toBe("age — sex —");
  });
});
