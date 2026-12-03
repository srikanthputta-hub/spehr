/**
 * Static allergen → SNOMED lookup for environmental, food, and drug-class allergens.
 * Used by Stream D of the six-stream coding pipeline.
 *
 * VALIDATION STATUS: every code below was looked up on tx.fhir.org
 * (CodeSystem/$lookup, SNOMED CT International 20260701, module
 * 900000000000207008) and confirmed ACTIVE with the display shown. The
 * 2026-12-03 audit flagged 14 entries; they were resolved by terminologist
 * sign-off the same day (decisions below). A code is never to be changed
 * without a fresh lookup. `needsReview` stays on the type for future
 * entries; nothing is flagged today.
 *
 * Terminologist decisions:
 *   - Record the substance the patient reacted to. Ingredients (ibuprofen,
 *     morphine, codeine, ...) get their own ingredient code, as cephalosporins
 *     already do; a class code is used only when the chart says the class.
 *   - "sulfa" means sulfonamide ANTIBIOTICS in practice -> 372788003
 *     "Sulfonamide antibacterial". The broad 387406002 "Sulfonamide" is used
 *     only when the chart literally says "sulfonamide", so a sulfa-antibiotic
 *     allergy does not alert on furosemide or celecoxib.
 *   - "iodine" (44588005) and "contrast dye" (426722004 Iodinated contrast
 *     media) are different substances and are no longer conflated. Plain
 *     "contrast" is NOT mapped: it may be gadolinium.
 *   - "milk" and "dairy" -> 3718001 Cow's milk (cow's-milk allergy is what
 *     "dairy allergy" means on a chart).
 *   - "bee" / "bee sting" -> 288328004 Bee venom: the substance, which is
 *     what the published "Allergy/Intolerance Substance, Environmental"
 *     value set contains.
 *   - "opioid" -> 404642006 Opioid receptor agonist (the class). Individual
 *     opioids are NOT collapsed into it: a morphine allergy does not imply a
 *     fentanyl allergy.
 */
export type AllergenHit = {
  snomed: string;
  display: string;
  /** True when the code failed validation (wrong concept, inactive, or not found). */
  needsReview?: boolean;
};

export const ALLERGEN_SNOMED: Record<string, AllergenHit> = {
  latex: { snomed: "111088007", display: "Latex" },
  iodine: { snomed: "44588005", display: "Iodine" },
  "contrast dye": { snomed: "426722004", display: "Iodinated contrast media" },
  "iodinated contrast": { snomed: "426722004", display: "Iodinated contrast media" },
  peanuts: { snomed: "762952008", display: "Peanut" },
  peanut: { snomed: "762952008", display: "Peanut" },
  "tree nuts": { snomed: "442571000124108", display: "Tree nut" },
  "tree nut": { snomed: "442571000124108", display: "Tree nut" },
  shellfish: { snomed: "735029006", display: "Shellfish" },
  eggs: { snomed: "102263004", display: "Egg" },
  egg: { snomed: "102263004", display: "Egg" },
  dairy: { snomed: "3718001", display: "Cow's milk" },
  milk: { snomed: "3718001", display: "Cow's milk" },
  pollen: { snomed: "256259004", display: "Pollen" },
  "bee sting": { snomed: "288328004", display: "Bee venom" },
  bee: { snomed: "288328004", display: "Bee venom" },
  penicillin: { snomed: "764146007", display: "Penicillin" },
  "penicillin g": { snomed: "764146007", display: "Penicillin" },
  amoxicillin: { snomed: "764146007", display: "Penicillin" },
  sulfa: { snomed: "372788003", display: "Sulfonamide antibacterial" },
  "sulfa drugs": { snomed: "372788003", display: "Sulfonamide antibacterial" },
  sulfamethoxazole: { snomed: "363528007", display: "Sulfamethoxazole" },
  trimethoprim: { snomed: "387179001", display: "Trimethoprim" },
  sulfonamide: { snomed: "387406002", display: "Sulfonamide" },
  sulfonamides: { snomed: "387406002", display: "Sulfonamide" },
  aspirin: { snomed: "387458008", display: "Aspirin" },
  nsaid: { snomed: "372665008", display: "Non-steroidal anti-inflammatory agent" },
  nsaids: { snomed: "372665008", display: "Non-steroidal anti-inflammatory agent" },
  ibuprofen: { snomed: "387207008", display: "Ibuprofen" },
  naproxen: { snomed: "372588000", display: "Naproxen" },
  ketorolac: { snomed: "372501008", display: "Ketorolac" },
  diclofenac: { snomed: "7034005", display: "Diclofenac" },
  celecoxib: { snomed: "116081000", display: "Celecoxib" },
  opioid: { snomed: "404642006", display: "Opioid receptor agonist" },
  opioids: { snomed: "404642006", display: "Opioid receptor agonist" },
  morphine: { snomed: "373529000", display: "Morphine" },
  codeine: { snomed: "387494007", display: "Codeine" },
  oxycodone: { snomed: "55452001", display: "Oxycodone" },
  hydrocodone: { snomed: "372671002", display: "Hydrocodone" },
  fentanyl: { snomed: "373492002", display: "Fentanyl" },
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
    /** Roots that must match a WHOLE word ("sulfa" must not match "sulfate"). */
    words?: string[];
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
    // Sulfonamides: the chart saying "sulfonamide" is the class; "sulfa" and the
    // sulfonamide antibiotics are the antibacterial concept (see header).
    { roots: ["sulfonamide"], snomed: "387406002", display: "Sulfonamide" },
    {
      roots: ["sulfamethoxazole", "co-trimoxazole", "cotrimoxazole", "bactrim"],
      // "sulfa" alone is a whole word: "morphine sulfate" / "magnesium sulfate" are not sulfa drugs.
      words: ["sulfa"],
      snomed: "372788003",
      display: "Sulfonamide antibacterial",
    },
    { roots: ["trimethoprim"], snomed: "387179001", display: "Trimethoprim" },
    // NSAIDs: ingredient first, class only when the chart says the class.
    { roots: ["ibuprofen"], snomed: "387207008", display: "Ibuprofen" },
    { roots: ["naproxen"], snomed: "372588000", display: "Naproxen" },
    { roots: ["ketorolac"], snomed: "372501008", display: "Ketorolac" },
    { roots: ["diclofenac"], snomed: "7034005", display: "Diclofenac" },
    { roots: ["celecoxib"], snomed: "116081000", display: "Celecoxib" },
    {
      roots: ["nsaid"],
      snomed: "372665008",
      display: "Non-steroidal anti-inflammatory agent",
    },
    // Opioids: ingredient first; "opioid" / "opiate" / "narcotic" is the class.
    { roots: ["morphine"], snomed: "373529000", display: "Morphine" },
    { roots: ["codeine"], snomed: "387494007", display: "Codeine" },
    { roots: ["oxycodone"], snomed: "55452001", display: "Oxycodone" },
    { roots: ["hydrocodone"], snomed: "372671002", display: "Hydrocodone" },
    { roots: ["fentanyl"], snomed: "373492002", display: "Fentanyl" },
    {
      roots: ["opioid", "opiate", "narcotic"],
      snomed: "404642006",
      display: "Opioid receptor agonist",
    },
    { roots: ["aspirin"], snomed: "387458008", display: "Aspirin" },
    // Environmental / food fallbacks — for slightly varied free text
    // (e.g. "peanut butter", "shellfish extract").
    { roots: ["latex"], snomed: "111088007", display: "Latex" },
    // Iodinated contrast before iodine so "iodinated contrast" is not read as iodine.
    {
      roots: [
        "contrast dye",
        "iodinated contrast",
        "iodine contrast",
        "ct contrast",
        "radiocontrast",
      ],
      snomed: "426722004",
      display: "Iodinated contrast media",
    },
    { roots: ["iodine"], snomed: "44588005", display: "Iodine" },
    { roots: ["peanut"], snomed: "762952008", display: "Peanut" },
    { roots: ["tree nut"], snomed: "442571000124108", display: "Tree nut" },
    { roots: ["shellfish"], snomed: "735029006", display: "Shellfish" },
    // Whole words: "egg" must not match "eggplant".
    { roots: [], words: ["egg", "eggs"], snomed: "102263004", display: "Egg" },
    { roots: ["dairy", "milk"], snomed: "3718001", display: "Cow's milk" },
    { roots: ["pollen"], snomed: "256259004", display: "Pollen" },
    // Whole word: "bee" must not match "beef" or "beet".
    { roots: [], words: ["bee", "bees"], snomed: "288328004", display: "Bee venom" },
  ];

  const keyWords = key.split(/[^a-z]+/).filter(Boolean);
  for (const fam of FAMILY_ROOTS) {
    const hit =
      fam.roots.some((root) => key.includes(root)) ||
      (fam.words ?? []).some((w) => keyWords.includes(w));
    if (hit) {
      return {
        snomed: fam.snomed,
        display: fam.display,
        ...(fam.needsReview ? { needsReview: true } : {}),
      };
    }
  }
  return null;
}
