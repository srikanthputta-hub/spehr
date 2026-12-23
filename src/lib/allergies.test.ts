import { expect, it } from "vitest";
import { withRecordedAllergies } from "@/lib/allergies";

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
