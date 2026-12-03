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

// Every code in the map, with the display SNOMED CT International 20260701 returns for it
// (tx.fhir.org CodeSystem/$lookup, 2026-12-03). A change here needs a fresh lookup.
const VERIFIED_DISPLAY: Record<string, string> = {
  "111088007": "Latex",
  "44588005": "Iodine",
  "426722004": "Iodinated contrast media",
  "762952008": "Peanut",
  "442571000124108": "Tree nut",
  "735029006": "Shellfish",
  "102263004": "Eggs (edible)",
  "3718001": "Cow's milk",
  "256259004": "Pollen",
  "288328004": "Bee venom",
  "764146007": "Penicillin",
  "372788003": "Sulfonamide antibacterial",
  "363528007": "Sulfamethoxazole",
  "387179001": "Trimethoprim",
  "387406002": "Sulfonamide",
  "387458008": "Aspirin",
  "372665008": "Non-steroidal anti-inflammatory agent",
  "387207008": "Ibuprofen",
  "372588000": "Naproxen",
  "372501008": "Ketorolac",
  "7034005": "Diclofenac",
  "116081000": "Celecoxib",
  "404642006": "Opioid receptor agonist",
  "373529000": "Morphine",
  "387494007": "Codeine",
  "55452001": "Oxycodone",
  "372671002": "Hydrocodone",
  "373492002": "Fentanyl",
  "764147003": "Cephalosporin",
  "387470007": "Cefazolin",
  "372670001": "Ceftriaxone",
  "96048006": "Cefepime",
  "387304003": "Cephalexin",
  "372833007": "Cefuroxime",
  "108677001": "Cefdinir",
};

// Codes the 2026-12-03 audit found wrong; none may come back.
const KNOWN_BAD = [
  "372639009",
  "372454002",
  "416897008",
  "372687004",
  "319898004",
  "373270004",
  "387033004",
];

describe("allergen-map — terminologist sign-off", () => {
  it("no entry is flagged and every code is a verified one", () => {
    for (const [k, hit] of Object.entries(ALLERGEN_SNOMED)) {
      expect(hit.needsReview, k).toBeUndefined();
      expect(VERIFIED_DISPLAY[hit.snomed], `${k} -> ${hit.snomed}`).toBeDefined();
    }
  });

  it("never emits a code the audit found wrong", () => {
    for (const hit of Object.values(ALLERGEN_SNOMED)) expect(KNOWN_BAD).not.toContain(hit.snomed);
    for (const n of [
      "sulfa",
      "Bactrim DS",
      "codeine 30 mg",
      "morphine sulfate",
      "iodine",
      "dairy",
    ]) {
      expect(KNOWN_BAD).not.toContain(lookupAllergenSnomed(n)?.snomed);
    }
  });

  it.each([
    ["iodine", "44588005"],
    ["contrast dye", "426722004"],
    ["Iodinated contrast", "426722004"],
    ["tree nuts", "442571000124108"],
    ["milk", "3718001"],
    ["dairy", "3718001"],
    ["bee sting", "288328004"],
    ["sulfa", "372788003"],
    ["Bactrim DS", "372788003"],
    ["sulfamethoxazole/trimethoprim", "372788003"],
    ["sulfonamide", "387406002"],
    ["nsaids", "372665008"],
    ["Ibuprofen 400 mg", "387207008"],
    ["naproxen sodium", "372588000"],
    ["morphine", "373529000"],
    ["codeine", "387494007"],
    ["acetaminophen with codeine", "387494007"],
    ["opioids", "404642006"],
    ["fentanyl", "373492002"],
  ])("%s resolves to %s", (name, code) => {
    expect(lookupAllergenSnomed(name)?.snomed).toBe(code);
  });

  it("iodine and contrast are different substances", () => {
    expect(lookupAllergenSnomed("iodine")?.snomed).not.toBe(
      lookupAllergenSnomed("contrast dye")?.snomed,
    );
  });

  it("plain 'contrast' is not coded (it may be gadolinium)", () => {
    expect(lookupAllergenSnomed("contrast")).toBeNull();
  });

  it("an individual opioid is not collapsed into the class", () => {
    expect(lookupAllergenSnomed("morphine")?.snomed).not.toBe(
      lookupAllergenSnomed("opioid")?.snomed,
    );
  });

  it("'sulfa' matches whole words only (sulfate salts are not sulfa drugs)", () => {
    expect(lookupAllergenSnomed("morphine sulfate")?.snomed).toBe("373529000");
    expect(lookupAllergenSnomed("magnesium sulfate")).toBeNull();
    expect(lookupAllergenSnomed("ferrous sulfate")).toBeNull();
  });

  it("'bee' and 'egg' match whole words only", () => {
    expect(lookupAllergenSnomed("beef")).toBeNull();
    expect(lookupAllergenSnomed("eggplant")).toBeNull();
    expect(lookupAllergenSnomed("bee")?.snomed).toBe("288328004");
    expect(lookupAllergenSnomed("egg")?.snomed).toBe("102263004");
  });

  it("does not flag validated entries", () => {
    for (const k of ["penicillin", "aspirin", "latex", "peanut", "cefazolin"]) {
      expect(lookupAllergenSnomed(k)?.needsReview).toBeUndefined();
    }
  });
});
