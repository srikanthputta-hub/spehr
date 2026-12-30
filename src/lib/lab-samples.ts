/**
 * Simulated laboratory results for the lab board, and the rule that lets one be released.
 *
 * Every test the queue can hold (lab-loinc-map.ts, the clinical scenarios, the order panels) is built from components
 * with a unit and a reference range. A patient whose diagnosis is a known clinical scenario gets that scenario's
 * values; anyone else gets a value inside the range. A test without components here (a culture grows for days) cannot
 * be simulated, and the board says so instead of releasing a report with nothing in it.
 */
import { labFromScenario, scenarioForPatient, type Presentation } from "@/lib/clinical-scenarios";
import { lookupLabLoinc, sameLabLoinc } from "@/lib/lab-loinc-map";
import { sampleForSex, sexSpecificRange, type LabFlag } from "@/lib/sex-specific-labs";

export interface LabValue {
  test: string;
  value: string;
  unit: string;
  range: string;
  flag: "H" | "L" | "CRITICAL" | "NORMAL";
}

interface Component {
  name: string;
  unit: string;
  ref: string;
  /** What a healthy sample reads. */
  lo: number;
  hi: number;
  decimals: number;
}

const c = (
  name: string,
  unit: string,
  ref: string,
  lo: number,
  hi: number,
  decimals = 0,
): Component => ({ name, unit, ref, lo, hi, decimals });

/** A result that is still being entered: it has no flag until its value can be compared with the range. */
export type LabEntry = Omit<LabValue, "flag"> & { flag: LabValue["flag"] | null };

/** By LOINC code (lab-loinc-map.ts). */
const COMPONENTS: Record<string, Component> = {
  "67151-1": c("Troponin T, high sensitivity", "ng/L", "<14", 3, 11),
  "89579-7": c("Troponin I, high sensitivity", "ng/L", "<20", 2, 16),
  "6598-7": c("Troponin T", "ng/mL", "<0.01", 0.001, 0.008, 3),
  "10839-9": c("Troponin I", "ng/mL", "<0.04", 0.01, 0.03, 2),
  "13969-1": c("CK-MB", "ng/mL", "0–6.3", 1, 5, 1),
  "2157-6": c("Creatine Kinase", "U/L", "30–200", 50, 170),
  "30934-4": c("BNP", "pg/mL", "<100", 15, 80),
  "4548-4": c("Hemoglobin A1c", "%", "4.0–5.6", 4.6, 5.5, 1),
  "5821-4": c("Urine WBC", "/HPF", "0–5", 0, 4),
  "26469-7": c("Synovial Fluid WBC", "/uL", "<200", 40, 160),
  "5811-5": c("Urine Specific Gravity", "ratio", "1.005–1.030", 1.01, 1.025, 3),
  "5803-2": c("Urine pH", "pH", "4.5–8.0", 5.5, 7, 1),
  "5799-2": c("Urine Leukocyte Esterase", "Leu/uL", "<25", 0, 15),
  "5802-4": c("Urine Nitrite", "mg/dL", "<0.05", 0, 0.03, 2),
  "2744-1": c("Arterial pH", "pH", "7.35–7.45", 7.37, 7.43, 2),
  "2019-8": c("Arterial pCO2", "mmHg", "35–45", 37, 43),
  "2703-7": c("Arterial pO2", "mmHg", "80–100", 84, 98),
  "1960-4": c("Arterial Bicarbonate", "mmol/L", "22–26", 23, 25),
  "2708-6": c("Arterial O2 Saturation", "%", "95–100", 96, 99),
  "718-7": c("Hemoglobin", "g/dL", "12.0–17.0", 12.8, 16.2, 1),
  "6690-2": c("WBC", "10*3/uL", "4.0–11.0", 5, 10, 1),
  "751-8": c("Neutrophils, absolute", "10*3/uL", "1.8–7.7", 2.5, 6.8, 1),
  "2160-0": c("Creatinine", "mg/dL", "0.6–1.3", 0.7, 1.2, 2),
  "2345-7": c("Glucose", "mg/dL", "70–140", 80, 130),
  "2951-2": c("Sodium", "mmol/L", "135–145", 137, 143),
  "2823-3": c("Potassium", "mmol/L", "3.5–5.1", 3.8, 4.8, 1),
  "19123-9": c("Magnesium", "mg/dL", "1.7–2.2", 1.8, 2.1, 1),
  "2777-1": c("Phosphate", "mg/dL", "2.5–4.5", 2.8, 4.2, 1),
  "6301-6": c("INR", "ratio", "0.9–1.1", 0.9, 1.1, 1),
  "14979-9": c("aPTT", "s", "25–35", 27, 33),
  "5902-2": c("Prothrombin Time", "s", "11.0–13.5", 11.4, 13.1, 1),
  "3255-7": c("Fibrinogen", "mg/dL", "200–400", 230, 370),
  "48065-7": c("D-dimer", "ug/mL FEU", "<0.50", 0.15, 0.42, 2),
  "14804-9": c("Lactate Dehydrogenase", "U/L", "140–280", 155, 260),
  "2524-7": c("Lactate", "mmol/L", "0.5–2.2", 0.8, 1.9, 1),
  "33959-8": c("Procalcitonin", "ng/mL", "<0.5", 0.05, 0.3, 2),
  "1988-5": c("C-Reactive Protein", "mg/L", "<10", 1, 8, 1),
  "4537-7": c("ESR", "mm/h", "0–20", 4, 17),
  "3040-3": c("Lipase", "U/L", "0–160", 20, 130),
  "1798-8": c("Amylase", "U/L", "30–110", 40, 100),
  "4544-3": c("Hematocrit", "%", "36–50", 38, 48, 1),
  "777-3": c("Platelets", "10*3/uL", "150–400", 180, 360),
  "2075-0": c("Chloride", "mmol/L", "98–107", 99, 106),
  "2028-9": c("Bicarbonate", "mmol/L", "22–28", 23, 27),
  "3094-0": c("BUN", "mg/dL", "7–20", 9, 18),
  "1995-0": c("Ionized Calcium", "mmol/L", "1.12–1.32", 1.15, 1.29, 2),
  "17861-6": c("Calcium", "mg/dL", "8.6–10.2", 8.9, 9.9, 1),
  "1742-6": c("ALT", "U/L", "7–56", 12, 45),
  "1920-8": c("AST", "U/L", "10–40", 14, 35),
  "6768-6": c("Alkaline Phosphatase", "U/L", "44–147", 55, 130),
  "1968-7": c("Direct Bilirubin", "mg/dL", "0.0–0.3", 0.1, 0.2, 1),
  "1975-2": c("Total Bilirubin", "mg/dL", "0.1–1.2", 0.3, 1, 1),
  "1751-7": c("Albumin", "g/dL", "3.5–5.0", 3.8, 4.7, 1),
  "2885-2": c("Total Protein", "g/dL", "6.0–8.3", 6.4, 7.9, 1),
  "13457-7": c("LDL Cholesterol", "mg/dL", "<130", 70, 120),
  "2085-9": c("HDL Cholesterol", "mg/dL", ">40", 45, 70),
  "2571-8": c("Triglycerides", "mg/dL", "<150", 60, 135),
  "2093-3": c("Total Cholesterol", "mg/dL", "<200", 140, 190),
  "3016-3": c("TSH", "mIU/L", "0.4–4.0", 0.8, 3.5, 2),
  "3024-7": c("Free T4", "ng/dL", "0.8–1.8", 0.9, 1.6, 1),
  "3298-7": c("Acetaminophen Level", "ug/mL", "<20", 0, 9),
  "2692-2": c("Serum Osmolality", "mOsm/kg", "275–295", 279, 292),
  "2857-1": c("PSA", "ng/mL", "0–4.0", 0.4, 3.2, 1),
  "3084-1": c("Uric Acid", "mg/dL", "3.5–7.2", 4, 6.8, 1),
};

const BMP = ["2345-7", "3094-0", "2160-0", "2951-2", "2823-3", "2075-0", "2028-9", "17861-6"];
/** A panel ordered as one test, by its own LOINC code. */
const PANELS: Record<string, string[]> = {
  "58410-2": ["6690-2", "718-7", "4544-3", "777-3"],
  "51990-0": BMP,
  "24323-8": [...BMP, "1742-6", "1920-8", "6768-6", "1975-2", "1751-7", "2885-2"],
  "24336-0": ["2744-1", "2019-8", "2703-7", "1960-4"],
  "24331-1": ["2093-3", "13457-7", "2085-9", "2571-8"],
  "24325-3": ["1742-6", "1920-8", "6768-6", "1975-2", "1968-7", "1751-7", "2885-2"],
  "24356-8": ["5811-5", "5803-2", "5799-2", "5802-4", "5821-4"],
};

/** Acidosis values a hyperglycemic crisis implies beyond the labs its scenario lists. All are abnormally low. */
const HYPERGLYCEMIC: Record<string, { from: number; to: number; critical?: number }> = {
  "2744-1": { from: 7.05, to: 7.28, critical: 7.2 },
  "2019-8": { from: 20, to: 31 },
  "1960-4": { from: 7, to: 15 },
  "2028-9": { from: 8, to: 16 },
};

export interface LabTestRef {
  test_type: string;
  loinc_code?: string | null;
}

/** The LOINC codes a report on this test must contain; empty when the test cannot be simulated. */
export function labComponents(test: LabTestRef): string[] {
  const own = test.loinc_code?.trim();
  for (const code of [own, lookupLabLoinc(test.test_type)?.code]) {
    if (!code) continue;
    if (PANELS[code]) return PANELS[code];
    const known = Object.keys(COMPONENTS).find((k) => sameLabLoinc(k, code));
    if (known) return [known];
  }
  return [];
}

export const canSimulate = (test: LabTestRef): boolean => labComponents(test).length > 0;

/** The empty lines of a report on this test, to be filled in by hand; none when the test has no known components. */
export const blankLab = (test: LabTestRef, sex: string | null | undefined): LabEntry[] =>
  labComponents(test).map((code) => {
    const { name, unit, ref } = COMPONENTS[code];
    const range = sexSpecificRange({ loinc: code, name }, sex)?.ref ?? ref;
    return { test: name, value: "", unit, range, flag: null };
  });

const WORD: Record<LabFlag, LabValue["flag"]> = { L: "L", H: "H", N: "NORMAL", C: "CRITICAL" };

/** The scenario behind a diagnosis, from the coded condition or whole words: "ischemic" is not "MI". */
function scenarioOf(p: Presentation) {
  const dx = (p.diagnosis ?? "").replace(/\bmi\b/gi, "myocardial infarction");
  return scenarioForPatient({ diagnosis: dx, chief_complaint: p.chief_complaint });
}

/** A result for every component of the test, or null when this test cannot be simulated. */
export function simulateLab(
  test: LabTestRef,
  patient: Presentation & { sex?: string | null },
): LabValue[] | null {
  const codes = labComponents(test);
  if (codes.length === 0) return null;
  const scenario = scenarioOf(patient);
  return codes.map((code) => {
    const spec = COMPONENTS[code];
    const draw = (lo: number, hi: number) =>
      Number((lo + Math.random() * (hi - lo)).toFixed(spec.decimals));
    const lab = scenario?.labs.find((l) => sameLabLoinc(l.loinc, code));
    const low = scenario?.key === "hyperglycemia" ? HYPERGLYCEMIC[code] : undefined;
    let sample: { value: number; flag: LabFlag };
    if (lab) sample = labFromScenario(lab).gen();
    else if (low) {
      const value = draw(low.from, low.to);
      sample = { value, flag: low.critical && value <= low.critical ? "C" : "L" };
    } else sample = { value: draw(spec.lo, spec.hi), flag: "N" };
    const own = sampleForSex(
      { loinc: code, name: spec.name, ref: lab?.ref ?? spec.ref },
      sample,
      patient.sex,
    );
    return {
      test: spec.name,
      value: own.value.toFixed(lab?.decimals ?? spec.decimals),
      unit: lab?.unit || spec.unit,
      range: own.ref,
      flag: WORD[own.flag],
    };
  });
}

/** Why a report may not be released, or null. A report needs a value, a unit and a flag for every component. */
export function releaseProblem(test: LabTestRef, results: readonly LabEntry[] | null | undefined) {
  if (!results?.length) return `There is no result for ${test.test_type}.`;
  for (const r of results) {
    const missing = [
      !r.value?.trim() && "value",
      !r.unit?.trim() && "unit",
      !(r.flag && Object.values(WORD).includes(r.flag)) && "flag",
    ].filter(Boolean);
    if (missing.length) return `${r.test || "A component"} has no ${missing.join(" and no ")}.`;
  }
  const missing = labComponents(test).filter(
    (code) => !results.some((r) => r.test === COMPONENTS[code].name),
  );
  return missing.length
    ? `The report is missing ${missing.map((code) => COMPONENTS[code].name).join(", ")}.`
    : null;
}

/** One line for the chart: "WBC: 18.5 10*3/uL [CRITICAL] | Hemoglobin: 13.9 g/dL". */
export const labSummary = (results: readonly LabValue[]): string =>
  results
    .map((r) => `${r.test}: ${r.value} ${r.unit}${r.flag === "NORMAL" ? "" : ` [${r.flag}]`}`)
    .join(" | ");
