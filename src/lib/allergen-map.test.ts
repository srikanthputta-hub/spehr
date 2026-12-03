import { describe, expect, it } from "vitest";
import { ALLERGEN_SNOMED, lookupAllergenSnomed } from "./allergen-map";

const PENICILLIN = "764146007";

describe("allergen-map — cephalosporins are not penicillin", () => {
  const cephalosporins = [
    "cephalosporin",
    "cefazolin",
    "ceftriaxone",
    "cefepime",
    "cephalexin",
    "cefuroxime",
    "cefdinir",
    // free-text / salt forms that go through the family-root fallback
    "Cefazolin sodium",
    "Ceftriaxone sodium 1 g",
    "Cephalosporins",
  ];
  it.each(cephalosporins)("%s does not resolve to Penicillin 764146007", (name) => {
    const hit = lookupAllergenSnomed(name);
    expect(hit).not.toBeNull();
    expect(hit!.snomed).not.toBe(PENICILLIN);
    expect(hit!.display).not.toBe("Penicillin");
  });

  it("uses the validated ingredient / class codes", () => {
    expect(lookupAllergenSnomed("Cefazolin")?.snomed).toBe("387470007");
    expect(lookupAllergenSnomed("cefazolin sodium")?.snomed).toBe("387470007");
    expect(lookupAllergenSnomed("cephalosporin")?.snomed).toBe("764147003");
  });

  it("keeps penicillin-family drugs on the Penicillin class code", () => {
    for (const n of ["penicillin", "Penicillin G", "amoxicillin", "amoxicillin/clavulanate"]) {
      expect(lookupAllergenSnomed(n)?.snomed).toBe(PENICILLIN);
    }
  });
});

describe("allergen-map — known-suspect entries stay flagged until signed off", () => {
  it.each([
    "iodine",
    "contrast dye",
    "tree nut",
    "dairy",
    "sulfa",
    "nsaid",
    "ibuprofen",
    "codeine",
    "morphine",
    "opioids",
  ])("%s is flagged needsReview", (k) => {
    expect(ALLERGEN_SNOMED[k]?.needsReview).toBe(true);
    expect(lookupAllergenSnomed(k)?.needsReview).toBe(true);
  });

  it("does not flag validated entries", () => {
    for (const k of ["penicillin", "aspirin", "latex", "peanut", "cefazolin"]) {
      expect(lookupAllergenSnomed(k)?.needsReview).toBeUndefined();
    }
  });
});
