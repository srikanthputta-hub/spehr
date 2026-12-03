import { describe, expect, it } from "vitest";
import {
  classifyAllergen,
  drugInAllergenClass,
  findAllergenClassGaps,
  allergenClassRequestName,
} from "../../supabase/functions/_shared/allergen-class";
import { QUOTED_REQUEST_NAME } from "../../supabase/functions/_shared/vsac-discovery";

describe("allergen classes", () => {
  it("classifies charted allergens and drug names, including salt/combination spellings", () => {
    expect(classifyAllergen("Penicillin G")?.key).toBe("penicillin");
    expect(classifyAllergen("Cefazolin")?.key).toBe("cephalosporin");
    expect(classifyAllergen("Sulfa")?.key).toBe("sulfonamide");
    expect(classifyAllergen("Morphine")?.key).toBe("opioid");
    expect(classifyAllergen("Latex")).toBeNull();
    const pen = classifyAllergen("Penicillin")!;
    expect(drugInAllergenClass("amoxicillin/clavulanate", pen)).toBe(true);
    expect(drugInAllergenClass("Lisinopril", pen)).toBe(false);
    expect(drugInAllergenClass("Apixaban", pen)).toBe(false);
  });

  it("does not let 'sulfa' match sulfate drugs", () => {
    const sulf = classifyAllergen("Sulfa")!;
    expect(drugInAllergenClass("magnesium sulfate", sulf)).toBe(false);
    expect(drugInAllergenClass("Bactrim DS", sulf)).toBe(true);
    // morphine sulfate belongs to opioids, not sulfonamides
    expect(classifyAllergen("morphine sulfate")?.key).toBe("opioid");
  });

  it("builds a gap only from the allergen's own code and class members", () => {
    const gaps = findAllergenClassGaps(
      [{ substance: "Penicillin", substance_snomed: "373270004" }],
      [
        { rxnorm_code: "723", rxnorm_display: "Amoxicillin" },
        { rxnorm_code: "29046", rxnorm_display: "Lisinopril" },
        { rxnorm_code: "1364430", rxnorm_display: "Apixaban" },
      ],
      [],
    );
    expect(gaps).toHaveLength(1);
    expect(gaps[0].seeds.map((s) => s.code).sort()).toEqual(["373270004", "723"]);
  });

  it("groups two allergens of one class into one request", () => {
    const gaps = findAllergenClassGaps(
      [
        { substance: "Morphine", substance_snomed: "373492002" },
        { substance: "Codeine", substance_snomed: "319898004" },
      ],
      [],
      [],
    );
    expect(gaps).toHaveLength(1);
    expect(gaps[0].label).toBe("Opioid");
    expect(gaps[0].seeds).toHaveLength(2);
  });

  it("the request name round-trips through the VSAC/UMLS keyword extractor", () => {
    expect(QUOTED_REQUEST_NAME.exec(allergenClassRequestName("Penicillin"))?.[1]).toBe(
      "Penicillin",
    );
  });
});
