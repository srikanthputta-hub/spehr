import { describe, expect, it } from "vitest";
import { allergyStatus, withRecordedAllergies } from "@/lib/allergies";

const row = { substance: "penicillin", reaction: null, severity: "high", status: "active" };

it("adds allergies that are only on the patient record, once each", () => {
  const patient = { allergies: "Penicillin (Hives), Sulfa", environmental_allergies: "Latex" };
  expect(withRecordedAllergies([row], patient).map((a) => a.substance)).toEqual([
    "penicillin",
    "Sulfa",
    "Latex",
  ]);
  expect(withRecordedAllergies([], patient)[0]).toMatchObject({ reaction: "Hives" });
  expect(withRecordedAllergies([], { allergies: "NKDA" })).toEqual([]);
});

describe("the allergies every screen shows", () => {
  it("lists drugs with reactions first, once each", () => {
    expect(
      allergyStatus(
        {
          allergies: "Penicillin (Hives); Latex (Rash, swelling)",
          environmental_allergies: "Latex, Pollen",
        },
        [],
      ),
    ).toMatchObject({
      state: "recorded",
      text: "Penicillin (Hives), Latex (Rash, swelling), Pollen",
    });
  });
  it("adds the charted rows, and a reaction the record lacks", () => {
    const p = { allergies: "Penicillin", environmental_allergies: null };
    expect(
      allergyStatus(p, [
        { substance: "penicillin", reaction: "Anaphylaxis" },
        { substance: "Codeine", reaction: null },
      ]).text,
    ).toBe("Penicillin (Anaphylaxis), Codeine");
    // A charted allergy wins over "NKDA" on the record.
    expect(allergyStatus({ allergies: "NKDA" }, [{ substance: "Sulfa" }]).state).toBe("recorded");
  });
  it("says there are none only when somebody recorded that", () => {
    for (const allergies of ["NKDA", "No known drug allergies", "None"])
      expect(allergyStatus({ allergies }, [])).toMatchObject({ state: "none", text: "NKDA" });
    expect(allergyStatus({ allergies: null }, [{ substance: "NKDA" }]).state).toBe("none");
    for (const allergies of ["", "  ", null, "Unknown", "Not recorded"])
      expect(allergyStatus({ allergies }, [])).toMatchObject({
        state: "unknown",
        text: "Not recorded",
      });
  });
  it("never says NKDA for a latex or food allergy, or while the rows have not been read", () => {
    const p = { allergies: "NKDA", environmental_allergies: "Latex, Shellfish" };
    expect(allergyStatus(p, []).text).toBe("Latex, Shellfish");
    expect(allergyStatus({ allergies: "NKDA" }, null)).toMatchObject({
      state: "unknown",
      text: "Not confirmed",
    });
  });
});
