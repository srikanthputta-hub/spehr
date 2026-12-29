import { describe, expect, it } from "vitest";
import {
  autoFillIntake,
  blankIntake,
  intakeDrugAllergies,
  intakeFromPatientRow,
  intakeToSoap,
} from "@/lib/intake-record";

describe("drug allergies on the admission form", () => {
  it("are not recorded until somebody asks", () => {
    const rec = blankIntake();
    expect(intakeDrugAllergies(rec)).toBeNull();
    expect(intakeToSoap(rec)).toContain("Allergies: Not recorded");
    expect(intakeToSoap(rec)).not.toContain("NKDA");
  });

  it("are NKDA only when the patient was asked", () => {
    const rec = { ...blankIntake(), noKnownDrugAllergies: true };
    expect(intakeDrugAllergies(rec)).toBe("NKDA");
    expect(intakeToSoap(rec)).toContain("NKDA");
  });

  it("list what was entered, without empty brackets or rows", () => {
    const drugAllergies = [
      { name: "Penicillin", reaction: "Hives" },
      { name: "Sulfa", reaction: " " },
      { name: " ", reaction: "Rash" },
    ];
    // An entry wins over a tick left on.
    expect(intakeDrugAllergies({ drugAllergies, noKnownDrugAllergies: true })).toBe(
      "Penicillin (Hives); Sulfa",
    );
  });

  it("keep the difference when a record is rebuilt from the chart", () => {
    const from = (allergies: string | null) =>
      intakeDrugAllergies(intakeFromPatientRow({ mrn: "MRN-1", allergies } as never));
    expect(from(null)).toBeNull();
    expect(from("NKDA")).toBe("NKDA");
    expect(from("Penicillin (Hives)")).toContain("Penicillin");
  });

  it("are answered by the simulated patient of auto-fill", () => {
    for (let i = 0; i < 30; i++) {
      const rec = autoFillIntake();
      expect(!!rec.noKnownDrugAllergies).toBe(rec.drugAllergies.length === 0);
    }
  });
});
