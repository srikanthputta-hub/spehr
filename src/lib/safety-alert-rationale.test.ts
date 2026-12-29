import { describe, expect, it } from "vitest";
import { AUTO_DECIDER, buildSafetyRationale, personRationale } from "@/lib/safety-alert-resolution";

const alert = {
  kind: "Drug-Drug" as const,
  drug: "Warfarin",
  drug_b: "Ibuprofen",
  allergy_name: null,
  family: "bleeding risk",
  severity: "Major",
  risk_score: 40,
};

describe("reason for a safety decision", () => {
  it("refuses an override without the person's own words", () => {
    for (const words of [null, "", "  ", "."])
      expect(personRationale(alert, "Overridden", "Dr. A", words)).toBeNull();
  });
  it("records the words as written, with no text added for the person", () => {
    expect(personRationale(alert, "Overridden", "Dr. A", " INR checked daily ")).toBe(
      "Overridden by Dr. A, risk score 40. INR checked daily",
    );
    expect(personRationale(alert, "Rejected", "Dr. A", "")).toBe(
      "Rejected by Dr. A, risk score 40. No reason given.",
    );
  });
  it("says that an automatic decision is the simulation's", () => {
    expect(AUTO_DECIDER).toBe("Auto (simulation)");
    for (const d of ["Overridden", "Rejected"] as const) {
      expect(buildSafetyRationale(alert, d)).toMatch(/^Automatic \w+ by the simulation/);
      expect(buildSafetyRationale(alert, d)).not.toMatch(/pharmacist|judged to outweigh/i);
    }
  });
});
