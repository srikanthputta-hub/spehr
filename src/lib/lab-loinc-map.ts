/**
 * Common lab-name → LOINC pre-map used as fast-path by Stream F.
 * Anything not matched here falls back to a live umls-proxy `loinc` search.
 *
 * The codes are the ones spehr's lab orders and results actually carry (lab_orders.loinc_code, checked 2026-12-16):
 * lactate 2524-7, BNP 30934-4, D-dimer 48065-7 and INR 6301-6. The codes this map used before (2519-9, 42637-9,
 * 48066-5, 34714-6) are kept as `aliases`: `sameLabLoinc` / `labLoincAliases` treat them as the same test, so
 * anything that matched an old code still matches. (2519-9 is not even a well-formed LOINC code: its check digit
 * would be 7.)
 */
export const LAB_LOINC: Array<{
  pattern: RegExp;
  code: string;
  display: string;
  aliases?: string[];
}> = [
  { pattern: /troponin\s*i/i, code: "10839-9", display: "Troponin I cardiac" },
  { pattern: /troponin\s*t/i, code: "6598-7", display: "Troponin T cardiac" },
  // before creatine kinase: "Creatine kinase MB" is the MB fraction, not total CK
  { pattern: /ck[- ]?mb|creatine\s*kinase[- ]*mb/i, code: "13969-1", display: "CK-MB" },
  { pattern: /creatine\s*kinase\b/i, code: "2157-6", display: "Creatine kinase" },
  { pattern: /\bbnp\b/i, code: "30934-4", display: "BNP", aliases: ["42637-9"] },
  // before hemoglobin / WBC: these names contain them but are different tests
  { pattern: /a1c\b/i, code: "4548-4", display: "Hemoglobin A1c" },
  { pattern: /urine\s*wbc/i, code: "5821-4", display: "Urine WBC" },
  { pattern: /synovial\s*(fluid\s*)?wbc/i, code: "26469-7", display: "Synovial Fluid WBC" },
  { pattern: /hemoglobin|hgb\b/i, code: "718-7", display: "Hemoglobin" },
  { pattern: /\bwbc\b|white blood/i, code: "6690-2", display: "WBC count" },
  { pattern: /creatinine/i, code: "2160-0", display: "Creatinine" },
  { pattern: /glucose/i, code: "2345-7", display: "Glucose" },
  { pattern: /sodium|\bna\b/i, code: "2951-2", display: "Sodium" },
  { pattern: /potassium|\bk\b/i, code: "2823-3", display: "Potassium" },
  { pattern: /\binr\b/i, code: "6301-6", display: "INR", aliases: ["34714-6"] },
  { pattern: /d[-\s]?dimer/i, code: "48065-7", display: "D-dimer", aliases: ["48066-5"] },
  // before lactate: "Lactate Dehydrogenase" is LDH (14804-9 in the live orders), not lactate
  {
    pattern: /lactate\s*dehydrogenase|\bldh\b/i,
    code: "14804-9",
    display: "Lactate dehydrogenase",
  },
  {
    pattern: /lactate|lactic\s*acid/i,
    code: "2524-7",
    display: "Lactate",
    aliases: ["2519-9"],
  },
  { pattern: /lipase/i, code: "3040-3", display: "Lipase" },
  { pattern: /hematocrit|\bhct\b/i, code: "4544-3", display: "Hematocrit" },
  { pattern: /platelet/i, code: "777-3", display: "Platelet count" },
  { pattern: /chloride/i, code: "2075-0", display: "Chloride" },
  { pattern: /bicarbonate|\bco2\b/i, code: "2028-9", display: "Bicarbonate (CO2)" },
  { pattern: /\bbun\b|urea nitrogen/i, code: "3094-0", display: "Blood urea nitrogen" },
];

export function lookupLabLoinc(name: string): { code: string; display: string } | null {
  const s = (name ?? "").trim();
  if (!s) return null;
  for (const m of LAB_LOINC) if (m.pattern.test(s)) return { code: m.code, display: m.display };
  return null;
}

/** Every code that names the same test as `code` (itself first, then the map's code and aliases). Pure. */
export function labLoincAliases(code: string): string[] {
  const c = String(code ?? "").trim();
  if (!c) return [];
  const m = LAB_LOINC.find((x) => x.code === c || (x.aliases ?? []).includes(c));
  if (!m) return [c];
  return [...new Set([c, m.code, ...(m.aliases ?? [])])];
}

/** Do two LOINC codes name the same test (equal, or one is the map's alias of the other)? Pure. */
export function sameLabLoinc(a: string, b: string): boolean {
  const x = String(a ?? "").trim();
  const y = String(b ?? "").trim();
  if (!x || !y) return false;
  return x === y || labLoincAliases(x).includes(y);
}
