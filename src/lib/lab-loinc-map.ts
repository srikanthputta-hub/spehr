/**
 * Common lab-name → LOINC pre-map used as fast-path by Stream F.
 * Anything not matched here falls back to a live umls-proxy `loinc` search.
 *
 * The codes are the ones spehr's lab orders and results actually carry (lab_orders.loinc_code, checked 2026-12-16):
 * lactate 2524-7, BNP 30934-4, D-dimer 48065-7 and INR 6301-6. The codes this map used before (2519-9, 42637-9,
 * 48066-5, 34714-6) are kept as `aliases`: `sameLabLoinc` / `labLoincAliases` treat them as the same test, so
 * anything that matched an old code still matches. (2519-9 is not even a well-formed LOINC code: its check digit
 * would be 7.)
 *
 * The first matching pattern wins, so a more specific name is listed before the one it contains.
 * public.resolve_lab_loinc() (supabase/migrations/20261222180000_workflow_consistency.sql) is the same list in SQL;
 * src/lib/workflow-consistency.db.test.ts fails when the two differ.
 */
export const LAB_LOINC: Array<{
  pattern: RegExp;
  code: string;
  display: string;
  aliases?: string[];
}> = [
  // High-sensitivity assays have their own codes; before the plain troponins
  {
    pattern: /(hs|high[- ]sensitivity)[- ]*(cardiac\s*)?troponin\s*t|troponin\s*t\W*(hs|high)/i,
    code: "67151-1",
    display: "Troponin T cardiac, high sensitivity",
  },
  {
    pattern: /(hs|high[- ]sensitivity)[- ]*(cardiac\s*)?troponin|troponin\s*i\W*(hs|high)/i,
    code: "89579-7",
    display: "Troponin I cardiac, high sensitivity",
  },
  { pattern: /troponin\s*t\b/i, code: "6598-7", display: "Troponin T cardiac" },
  { pattern: /troponin/i, code: "10839-9", display: "Troponin I cardiac" },
  // before creatine kinase: "Creatine kinase MB" is the MB fraction, not total CK
  { pattern: /ck[- ]?mb|creatine\s*kinase[- ]*mb/i, code: "13969-1", display: "CK-MB" },
  { pattern: /creatine\s*kinase\b|\bck\b|\bcpk\b/i, code: "2157-6", display: "Creatine kinase" },
  { pattern: /\bbnp\b/i, code: "30934-4", display: "BNP", aliases: ["42637-9"] },
  // panels ordered as one test
  {
    pattern: /\bcbc\b|complete\s*blood\s*count/i,
    code: "58410-2",
    display: "CBC panel - Blood by automated count",
  },
  {
    pattern: /\bcmp\b|comprehensive\s*metabolic/i,
    code: "24323-8",
    display: "Comprehensive metabolic panel",
  },
  {
    pattern: /\bbmp\b|basic\s*metabolic/i,
    code: "51990-0",
    display: "Basic metabolic panel - Blood",
  },
  {
    pattern: /\babg\b|arterial\s*blood\s*gas/i,
    code: "24336-0",
    display: "Gas panel - Arterial blood",
  },
  { pattern: /lipid\s*(panel|profile)/i, code: "24331-1", display: "Lipid panel" },
  {
    pattern: /(hepatic|liver)\s*(function|panel)|\blfts?\b/i,
    code: "24325-3",
    display: "Hepatic function panel",
  },
  { pattern: /urinalysis/i, code: "24356-8", display: "Urinalysis complete panel" },
  { pattern: /blood\s*culture/i, code: "600-7", display: "Blood culture" },
  { pattern: /urine\s*culture/i, code: "630-4", display: "Urine culture" },
  // before hemoglobin / WBC / pH: these names contain them but are different tests
  { pattern: /a1c\b/i, code: "4548-4", display: "Hemoglobin A1c" },
  { pattern: /urine\s*wbc/i, code: "5821-4", display: "Urine WBC" },
  { pattern: /synovial\s*(fluid\s*)?wbc/i, code: "26469-7", display: "Synovial Fluid WBC" },
  {
    pattern: /urine\s*(sg\b|specific\s*gravity)/i,
    code: "5811-5",
    display: "Urine specific gravity",
  },
  { pattern: /urine\s*ph\b/i, code: "5803-2", display: "Urine pH" },
  { pattern: /leukocyte\s*esterase/i, code: "5799-2", display: "Urine leukocyte esterase" },
  { pattern: /urine\s*nitrites?/i, code: "5802-4", display: "Urine nitrite" },
  { pattern: /arterial\s*ph\b|^ph$/i, code: "2744-1", display: "Arterial pH" },
  { pattern: /\bpa?co2\b/i, code: "2019-8", display: "Arterial pCO2" },
  { pattern: /\bpa?o2\b/i, code: "2703-7", display: "Arterial pO2" },
  {
    pattern: /arterial\s*(bicarbonate|hco3)|^hco3$/i,
    code: "1960-4",
    display: "Arterial bicarbonate",
  },
  { pattern: /arterial\s*o2\s*sat|\bsao2\b/i, code: "2708-6", display: "Arterial O2 saturation" },
  { pattern: /hemoglobin|hgb\b/i, code: "718-7", display: "Hemoglobin" },
  { pattern: /\bwbc\b|white blood/i, code: "6690-2", display: "WBC count" },
  { pattern: /neutrophil|\banc\b/i, code: "751-8", display: "Neutrophils, absolute" },
  { pattern: /creatinine/i, code: "2160-0", display: "Creatinine" },
  { pattern: /glucose/i, code: "2345-7", display: "Glucose" },
  { pattern: /sodium|\bna\b/i, code: "2951-2", display: "Sodium" },
  { pattern: /potassium|\bk\b/i, code: "2823-3", display: "Potassium" },
  { pattern: /magnesium/i, code: "19123-9", display: "Magnesium" },
  { pattern: /phosph(ate|orus)/i, code: "2777-1", display: "Phosphate" },
  // INR before PT: "PT/INR" rows hold an INR
  { pattern: /\binr\b/i, code: "6301-6", display: "INR", aliases: ["34714-6"] },
  { pattern: /\ba?ptt\b|partial\s*thromboplastin/i, code: "14979-9", display: "aPTT" },
  { pattern: /\bpt\b|prothrombin\s*time/i, code: "5902-2", display: "Prothrombin time" },
  { pattern: /fibrinogen/i, code: "3255-7", display: "Fibrinogen" },
  { pattern: /d[-\s]?dimer/i, code: "48065-7", display: "D-dimer", aliases: ["48066-5"] },
  // before lactate: "Lactate Dehydrogenase" is LDH (14804-9 in the live orders), not lactate
  {
    pattern: /lactate\s*dehydrogenase|\bldh\b/i,
    code: "14804-9",
    display: "Lactate dehydrogenase",
  },
  { pattern: /lactate|lactic\s*acid/i, code: "2524-7", display: "Lactate", aliases: ["2519-9"] },
  { pattern: /procalcitonin/i, code: "33959-8", display: "Procalcitonin" },
  { pattern: /c[- ]?reactive\s*protein|\bcrp\b/i, code: "1988-5", display: "C-reactive protein" },
  { pattern: /\besr\b|sedimentation\s*rate/i, code: "4537-7", display: "ESR" },
  { pattern: /\blipase\b/i, code: "3040-3", display: "Lipase" },
  { pattern: /\bamylase\b/i, code: "1798-8", display: "Amylase" },
  { pattern: /hematocrit|\bhct\b/i, code: "4544-3", display: "Hematocrit" },
  { pattern: /platelet/i, code: "777-3", display: "Platelet count" },
  { pattern: /chloride/i, code: "2075-0", display: "Chloride" },
  { pattern: /bicarbonate|\bco2\b/i, code: "2028-9", display: "Bicarbonate (CO2)" },
  { pattern: /\bbun\b|urea nitrogen/i, code: "3094-0", display: "Blood urea nitrogen" },
  {
    pattern: /ioni[sz]ed\s*calcium|calcium,?\s*ioni[sz]ed/i,
    code: "1995-0",
    display: "Ionized calcium",
  },
  { pattern: /\bcalcium\b/i, code: "17861-6", display: "Calcium" },
  {
    pattern: /\balt\b|alanine\s*(amino)?transaminase|alanine\s*aminotransferase/i,
    code: "1742-6",
    display: "ALT",
  },
  {
    pattern: /\bast\b|aspartate\s*(amino)?transaminase|aspartate\s*aminotransferase/i,
    code: "1920-8",
    display: "AST",
  },
  { pattern: /alkaline\s*phosphatase|\balp\b/i, code: "6768-6", display: "Alkaline phosphatase" },
  { pattern: /direct\s*bilirubin/i, code: "1968-7", display: "Direct bilirubin" },
  { pattern: /bilirubin/i, code: "1975-2", display: "Total bilirubin" },
  { pattern: /\balbumin\b/i, code: "1751-7", display: "Albumin" },
  { pattern: /total\s*protein/i, code: "2885-2", display: "Total protein" },
  { pattern: /\bldl\b/i, code: "13457-7", display: "LDL cholesterol" },
  { pattern: /\bhdl\b/i, code: "2085-9", display: "HDL cholesterol" },
  { pattern: /triglyceride/i, code: "2571-8", display: "Triglycerides" },
  { pattern: /cholesterol/i, code: "2093-3", display: "Total cholesterol" },
  { pattern: /\btsh\b|thyroid\s*stimulating/i, code: "3016-3", display: "TSH" },
  { pattern: /free\s*t4/i, code: "3024-7", display: "Free T4" },
  { pattern: /acetaminophen/i, code: "3298-7", display: "Acetaminophen level" },
  { pattern: /osmolality/i, code: "2692-2", display: "Serum osmolality" },
  { pattern: /\bpsa\b|prostate\s*specific/i, code: "2857-1", display: "PSA" },
  { pattern: /uric\s*acid/i, code: "3084-1", display: "Uric acid" },
];

export function lookupLabLoinc(name: string): { code: string; display: string } | null {
  const s = (name ?? "").trim();
  if (!s) return null;
  for (const m of LAB_LOINC) if (m.pattern.test(s)) return { code: m.code, display: m.display };
  return null;
}

/** The LOINC code and name to show for a lab row: its own code, else the one for its test name. Pure. */
export function labLoincFor(row: {
  test_type?: string | null;
  loinc_code?: string | null;
  loinc_display?: string | null;
}): { code: string; display: string } | null {
  const byName = lookupLabLoinc(row.test_type ?? "");
  const code = String(row.loinc_code ?? "").trim();
  if (!code) return byName;
  const mapped = LAB_LOINC.find((x) => x.code === code)?.display;
  return { code, display: mapped ?? row.loinc_display ?? row.test_type ?? code };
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
