/**
 * Static allergen → SNOMED lookup for environmental, food, and drug-class allergens.
 * Used by Stream D of the six-stream coding pipeline.
 *
 * VALIDATION STATUS (audited 2026-12-03 against SNOMED CT International
 * 20260701 via tx.fhir.org CodeSystem/$lookup, and against RxNorm links from
 * RxNav `allProperties?prop=codes`):
 *   - Entries WITHOUT `needsReview` resolve to an active concept whose name
 *     matches the label.
 *   - Entries WITH `needsReview: true` are KNOWN-SUSPECT and are deliberately
 *     left unchanged pending terminologist sign-off (see PR "needs
 *     terminologist sign-off"). Never "fix" one by guessing a code: a
 *     replacement must be looked up and validated as an active concept first.
 */
export type AllergenHit = {
  snomed: string;
  display: string;
  /** True when the code failed validation (wrong concept, inactive, or not found). */
  needsReview?: boolean;
};

export const ALLERGEN_SNOMED: Record<string, AllergenHit> = {
  latex: { snomed: "111088007", display: "Latex" },
  // NEEDS REVIEW: 372639009 is "Fluoride" in SNOMED CT Intl 20260701, not iodine.
  iodine: { snomed: "372639009", display: "Iodine", needsReview: true },
  "contrast dye": { snomed: "372639009", display: "Contrast dye", needsReview: true },
  peanuts: { snomed: "762952008", display: "Peanut" },
  peanut: { snomed: "762952008", display: "Peanut" },
  // NEEDS REVIEW: 762952008 is "Peanut" (a legume), not tree nut.
  "tree nuts": { snomed: "762952008", display: "Tree nut", needsReview: true },
  "tree nut": { snomed: "762952008", display: "Tree nut", needsReview: true },
  shellfish: { snomed: "735029006", display: "Shellfish" },
  eggs: { snomed: "102263004", display: "Egg" },
  egg: { snomed: "102263004", display: "Egg" },
  // NEEDS REVIEW: 372454002 does not resolve in SNOMED CT Intl 20260701.
  dairy: { snomed: "372454002", display: "Dairy product", needsReview: true },
  milk: { snomed: "372454002", display: "Milk", needsReview: true },
  pollen: { snomed: "256259004", display: "Pollen" },
  // NEEDS REVIEW (display only): 288328004 is active but its name is "Bee venom",
  // not "Bee sting" (the sting is an event/finding, the venom is the substance).
  "bee sting": { snomed: "288328004", display: "Bee sting", needsReview: true },
  bee: { snomed: "288328004", display: "Bee sting", needsReview: true },
  penicillin: { snomed: "764146007", display: "Penicillin" },
  "penicillin g": { snomed: "764146007", display: "Penicillin" },
  amoxicillin: { snomed: "764146007", display: "Penicillin" },
  // NEEDS REVIEW: 416897008 is "Tumor necrosis factor alpha inhibitor-containing
  // product" in SNOMED CT Intl 20260701, not a sulfonamide.
  sulfa: { snomed: "416897008", display: "Sulfonamide", needsReview: true },
  sulfonamide: { snomed: "416897008", display: "Sulfonamide", needsReview: true },
  "sulfa drugs": { snomed: "416897008", display: "Sulfonamide", needsReview: true },
  aspirin: { snomed: "387458008", display: "Aspirin" },
  // NEEDS REVIEW: 372687004 is "Amoxicillin (substance)", not NSAID.
  nsaid: { snomed: "372687004", display: "NSAID", needsReview: true },
  nsaids: { snomed: "372687004", display: "NSAID", needsReview: true },
  ibuprofen: { snomed: "372687004", display: "NSAID", needsReview: true },
  // NEEDS REVIEW: 319898004 does not resolve in SNOMED CT Intl 20260701.
  codeine: { snomed: "319898004", display: "Codeine", needsReview: true },
  // NEEDS REVIEW: 373492002 is "Fentanyl", not an opioid class and not morphine.
  morphine: { snomed: "373492002", display: "Opioid", needsReview: true },
  opioids: { snomed: "373492002", display: "Opioid", needsReview: true },
  // Cephalosporins were previously coded as 764146007 "Penicillin" (a different
  // substance class). Each code below was validated active in SNOMED CT Intl
  // 20260701 (tx.fhir.org $lookup) and, for the ingredients, matches the SNOMED
  // code RxNorm itself links to the ingredient (RxNav allProperties).
  cephalosporin: { snomed: "764147003", display: "Cephalosporin" },
  cefazolin: { snomed: "387470007", display: "Cefazolin" },
  ceftriaxone: { snomed: "372670001", display: "Ceftriaxone" },
  cefepime: { snomed: "96048006", display: "Cefepime" },
  cephalexin: { snomed: "387304003", display: "Cephalexin" },
  cefuroxime: { snomed: "372833007", display: "Cefuroxime" },
  cefdinir: { snomed: "108677001", display: "Cefdinir" },
};

export function lookupAllergenSnomed(name: string): AllergenHit | null {
  const key = (name ?? "").trim().toLowerCase();
  if (!key) return null;
  const exact = ALLERGEN_SNOMED[key];
  if (exact) return exact;

  // Fallback: substring/keyword match against family "root" terms so that
  // RxNorm salt-form and combination names (e.g. "penicillin V potassium",
  // "amoxicillin trihydrate", "amoxicillin/clavulanate") still resolve to
  // the correct class-level SNOMED code used by Rule 1 in the Safety Alerts
  // Engine. Order families from most-specific class first; environmental /
  // food roots come last so drug-class roots win on ambiguous free text.
  const FAMILY_ROOTS: Array<{
    roots: string[];
    snomed: string;
    display: string;
    needsReview?: boolean;
  }> = [
    {
      // Penicillin family. Cephalosporins are NOT folded in here any more: a
      // cephalosporin allergy is a different substance class and must not be
      // recorded as a penicillin allergy (see the cephalosporin families below).
      roots: [
        "penicillin",
        "amoxicillin",
        "ampicillin",
        "piperacillin",
        "oxacillin",
        "dicloxacillin",
        "nafcillin",
        "cloxacillin",
        "methicillin",
        "ticarcillin",
      ],
      snomed: "764146007",
      display: "Penicillin",
    },
    // Cephalosporins: ingredient-level families first (salt forms such as
    // "cefazolin sodium" resolve to the ingredient), then the class code for
    // free text that only says "cephalosporin". Codes validated as above.
    { roots: ["cefazolin"], snomed: "387470007", display: "Cefazolin" },
    { roots: ["ceftriaxone"], snomed: "372670001", display: "Ceftriaxone" },
    { roots: ["cefepime"], snomed: "96048006", display: "Cefepime" },
    { roots: ["cephalexin"], snomed: "387304003", display: "Cephalexin" },
    { roots: ["cefuroxime"], snomed: "372833007", display: "Cefuroxime" },
    { roots: ["cefdinir"], snomed: "108677001", display: "Cefdinir" },
    { roots: ["cephalosporin"], snomed: "764147003", display: "Cephalosporin" },
    {
      // NEEDS REVIEW: 416897008 is a TNF-alpha inhibitor product, not a sulfonamide.
      roots: ["sulfamethoxazole", "trimethoprim", "bactrim", "sulfonamide", "sulfa"],
      snomed: "416897008",
      display: "Sulfonamide",
      needsReview: true,
    },
    {
      // NEEDS REVIEW: 372687004 is Amoxicillin (substance), not NSAID.
      roots: ["ibuprofen", "naproxen", "ketorolac", "celecoxib", "diclofenac", "nsaid"],
      snomed: "372687004",
      display: "NSAID",
      needsReview: true,
    },
    {
      // NEEDS REVIEW: 373492002 is Fentanyl, not an opioid class.
      roots: ["morphine", "codeine", "oxycodone", "hydrocodone", "fentanyl", "opioid"],
      snomed: "373492002",
      display: "Opioid",
      needsReview: true,
    },
    { roots: ["aspirin"], snomed: "387458008", display: "Aspirin" },
    // Environmental / food fallbacks — for slightly varied free text
    // (e.g. "peanut butter", "shellfish extract").
    { roots: ["latex"], snomed: "111088007", display: "Latex" },
    // NEEDS REVIEW: 372639009 is Fluoride, not iodine.
    {
      roots: ["contrast dye", "iodine"],
      snomed: "372639009",
      display: "Iodine",
      needsReview: true,
    },
    { roots: ["peanut"], snomed: "762952008", display: "Peanut" },
    // NEEDS REVIEW: 762952008 is Peanut, not tree nut.
    { roots: ["tree nut"], snomed: "762952008", display: "Tree nut", needsReview: true },
    { roots: ["shellfish"], snomed: "735029006", display: "Shellfish" },
    { roots: ["egg"], snomed: "102263004", display: "Egg" },
    // NEEDS REVIEW: 372454002 does not resolve in SNOMED CT Intl 20260701.
    { roots: ["dairy", "milk"], snomed: "372454002", display: "Dairy product", needsReview: true },
    { roots: ["pollen"], snomed: "256259004", display: "Pollen" },
    // NEEDS REVIEW (display only): 288328004 is "Bee venom".
    { roots: ["bee"], snomed: "288328004", display: "Bee sting", needsReview: true },
  ];

  for (const fam of FAMILY_ROOTS) {
    for (const root of fam.roots) {
      if (key.includes(root)) {
        return {
          snomed: fam.snomed,
          display: fam.display,
          ...(fam.needsReview ? { needsReview: true } : {}),
        };
      }
    }
  }
  return null;
}
