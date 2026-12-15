/**
 * The use catalogue: value sets the platform will actually USE, as orders the Auto Terminologist places.
 *
 * Each entry names a set, the consumer that will read it, and the behaviour it drives (a `UseSpec`, the same shape
 * `value_set_uses` and `packet_link_use` take). The cycle places an order for it (catalogue-orders.ts): a waiting
 * `value_set_dependencies` row the requirement pass turns into a brief, with the use carried in the packet's
 * `consumer_ref.use`, so "Finish in SPEHR" wires the use on import and the set works on arrival.
 *
 * `search` is the search plan the content author follows (merged into SEARCH_PLAN_REGISTRY in requirement-content.ts,
 * keyed by the normalised set name). The terms are starting points; the author checks every one against UMLS at run
 * time and records the ones that did not match.
 *
 * `adopts`: slugs of existing draft packets for the same concept. Where one is still open and editable the order
 * advances it (attaches the requirement and the use) instead of creating a duplicate.
 *
 * Data only (plus two pure lookups). Source: docs/use-catalogue/wave1.md, STRONG items that work on import with an
 * existing use kind and still need authoring. Sets that are already published are bound by migration instead
 * (20261215160000_wave1_bind_published.sql).
 *
 * Second half of wave 1: the drug sets (RxNorm) for the two-set kinds drug_pair_alert and drug_condition_alert. Each
 * drug set is its own order and carries the WHOLE rule in its use (both set names), so "Finish in SPEHR" wires it
 * when that set is imported, and the engine fires the rule once every set it names is published. A pair is two
 * orders with the same rule_key; the condition partner "SPEHR Chronic Kidney Disease" is the chart-chip order above
 * (read by library name), not a second order. Then the acute-pathway sets whose live codes sit on
 * patients.snomed_codes (ACS, febrile neutropenia: order-set triggers; acute PE: condition alert), which the
 * consumers and the live-match check now read.
 */

import type { UseSpec } from "./value-set-uses.ts";

export type CatalogueSearch = { terms: string[]; shape: "one_root" | "members" };

export type CatalogueOrder = {
  /** The dependency name the consumer binds (also the brief's title). Equal to `use.value_set_name`. */
  name: string;
  wave: number;
  /** Rank within the wave (lower is placed first). */
  rank: number;
  vocabulary: "SNOMED CT" | "RxNorm" | "LOINC";
  /** Human label of the consumer (as on the board). */
  consumer_label: string;
  consumer_file: string;
  /** The dependency row's purpose (a sentence: what the consumer does with it). */
  purpose: string;
  use: UseSpec;
  search: CatalogueSearch;
  adopts?: string[];
};

const CHIPS = "Patient Condition Flags";
const CHIPS_FILE = "src/lib/condition-flags.ts";
const ALERTS = "Safety Alerts Engine";
const ALERTS_FILE = "src/lib/safety-alerts-engine.ts";
const CDS = "CDS Order Sets";
const CDS_FILE = "src/hooks/useCdsSuggestionsWatcher.ts";
const CKD = "SPEHR Chronic Kidney Disease";

const QT = "SPEHR QT Prolonging Drugs";
const RAAS = "SPEHR ACE Inhibitors and ARBs";
const POTASSIUM = "SPEHR Potassium Supplements and Potassium-Sparing Diuretics";
const NEPHROTOXIC = "SPEHR Nephrotoxic Drugs";
const RENAL = "SPEHR Renally Cleared Drugs Requiring Dose Adjustment";

const QT_RULE = {
  rule_key: "rule8-qt-prolongation",
  message:
    "⚠ QT Prolongation Risk — two QT-prolonging drugs are active together: check a 12-lead ECG (QTc), potassium and magnesium, and consider an alternative",
  severity: "HIGH",
  kind: "Drug-Drug",
  a_set: QT,
  b_set: QT,
  rule_order: 8,
};
const RAAS_RULE = {
  rule_key: "rule9-raas-hyperkalaemia",
  message:
    "⚠ Hyperkalaemia Risk — ACE inhibitor or ARB with potassium or a potassium-sparing diuretic: check serum potassium and renal function before continuing",
  severity: "HIGH",
  kind: "Drug-Drug",
  a_set: RAAS,
  b_set: POTASSIUM,
  rule_order: 9,
};

const drugPair = (name: string, config: Record<string, unknown>): UseSpec => ({
  use_type: "drug_pair_alert",
  consumer: ALERTS,
  value_set_name: name,
  config: { ...config },
});
const drugCondition = (name: string, config: Record<string, unknown>): UseSpec => ({
  use_type: "drug_condition_alert",
  consumer: ALERTS,
  value_set_name: name,
  config: { ...config, drug_set: name, condition_set: CKD },
});

const chip = (name: string, label: string, title: string, order: number): UseSpec => ({
  use_type: "chart_chip",
  consumer: CHIPS,
  value_set_name: name,
  config: { label, title, order },
});

export const USE_CATALOGUE: readonly CatalogueOrder[] = [
  {
    name: "SPEHR Heart Failure",
    wave: 1,
    rank: 1,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose: 'Chart chip "HF": heart failure on the patient\'s problem list',
    use: chip("SPEHR Heart Failure", "HF", "Heart failure", 90),
    search: { shape: "one_root", terms: ["Heart failure", "Cardiac failure"] },
    adopts: ["heart-failure-b1a5bd5f"],
  },
  {
    name: "SPEHR Chronic Kidney Disease",
    wave: 1,
    rank: 2,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose: 'Chart chip "CKD": chronic kidney disease, any stage',
    use: chip("SPEHR Chronic Kidney Disease", "CKD", "Chronic kidney disease", 100),
    search: { shape: "one_root", terms: ["Chronic kidney disease", "Chronic renal disease"] },
    adopts: ["chronic-kidney-disease-3aef3f7e"],
  },
  {
    name: "SPEHR Fall Risk Conditions",
    wave: 1,
    rank: 3,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose:
      'Chart chip "Fall risk": a fall, hip fracture, syncope, acute confusion, osteoporosis or hemiparesis on record',
    use: chip(
      "SPEHR Fall Risk Conditions",
      "Fall risk",
      "Fall risk: fall, fracture, syncope, delirium or osteoporosis on record",
      130,
    ),
    search: {
      shape: "members",
      terms: [
        "Fall",
        "Syncope",
        "Confusional state",
        "Delirium",
        "Osteoporosis",
        "Fracture of neck of femur",
        "Fracture of hip",
        "Hemiparesis",
        "Hemiplegia",
      ],
    },
  },
  {
    // One root (363346000) would be far above VSAC's 5,000-concept rule limit and its descendants include "in
    // remission" concepts a rule cannot leave out, so the set is a list built per site (the author trims it to 400,
    // keeping codes in live use first). Supersedes the three per-site drafts.
    name: "SPEHR Malignant Neoplastic Disease",
    wave: 1,
    rank: 5,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose: 'Chart chip "Cancer": an active malignant neoplasm, any site',
    use: chip("SPEHR Malignant Neoplastic Disease", "Cancer", "Malignant neoplastic disease", 120),
    search: {
      shape: "members",
      terms: [
        "Malignant neoplasm of breast",
        "Malignant tumor of breast",
        "Malignant neoplasm of prostate",
        "Malignant tumor of prostate",
        "Malignant neoplasm of colon",
        "Malignant tumor of colon",
        "Malignant neoplasm of lung",
        "Malignant tumor of lung",
        "Malignant neoplasm of rectum",
        "Malignant neoplasm of pancreas",
        "Malignant neoplasm of ovary",
        "Malignant neoplasm of urinary bladder",
        "Malignant melanoma",
        "Leukemia",
        "Lymphoma",
        "Multiple myeloma",
      ],
    },
  },
  {
    name: "SPEHR Hyperglycemic Crisis",
    wave: 1,
    rank: 7,
    vocabulary: "SNOMED CT",
    consumer_label: "Safety alert: condition rule 7",
    consumer_file: ALERTS_FILE,
    purpose:
      "Condition alert rule 7: DKA or hyperosmolar hyperglycaemic state as a current diagnosis starts the insulin-infusion protocol",
    use: {
      use_type: "condition_alert",
      consumer: ALERTS,
      value_set_name: "SPEHR Hyperglycemic Crisis",
      config: {
        rule_key: "rule7-hyperglycaemic-crisis",
        message:
          "⚠ Hyperglycaemic Crisis — DKA/HHS protocol: insulin infusion, hourly glucose, potassium before insulin, ketones and ABG",
        severity: "HIGH",
        kind: "Clinical-Acuity",
        rule_order: 7,
        set_order: 1,
      },
    },
    search: {
      shape: "members",
      terms: [
        "Diabetic ketoacidosis",
        "Ketoacidosis due to diabetes mellitus",
        "Hyperosmolar hyperglycemic state",
        "Hyperosmolar non-ketotic state",
        "Hyperglycemic crisis due to diabetes mellitus",
        "Hyperglycemic crisis",
      ],
    },
  },
  {
    name: "SPEHR Asthma",
    wave: 1,
    rank: 8,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose: 'Chart chip "Asthma": asthma, including an acute exacerbation',
    use: chip("SPEHR Asthma", "Asthma", "Asthma", 110),
    search: { shape: "one_root", terms: ["Asthma", "Bronchial asthma"] },
  },
  {
    // One set, both sides of the pair: two DIFFERENT QT drugs (a second order of the same drug is not a pair).
    name: QT,
    wave: 1,
    rank: 10,
    vocabulary: "RxNorm",
    consumer_label: "Safety alert: drug pair rule 8",
    consumer_file: ALERTS_FILE,
    purpose:
      "Drug pair rule 8: two different QT-prolonging drugs active together raise a torsades risk alert",
    use: drugPair(QT, QT_RULE),
    search: {
      shape: "members",
      terms: [
        "Ondansetron",
        "Azithromycin",
        "Erythromycin",
        "Levofloxacin",
        "Moxifloxacin",
        "Haloperidol",
        "Droperidol",
        "Methadone",
        "Amiodarone",
        "Sotalol",
        "Citalopram",
        "Escitalopram",
      ],
    },
  },
  {
    // Ingredients listed one by one (not the two class substances): a class expansion can exceed the authoring's
    // substance cap and drop the drugs actually ordered (lisinopril).
    name: RAAS,
    wave: 1,
    rank: 11,
    vocabulary: "RxNorm",
    consumer_label: "Safety alert: drug pair rule 9",
    consumer_file: ALERTS_FILE,
    purpose:
      "Drug pair rule 9: an ACE inhibitor or ARB with potassium or a potassium-sparing diuretic raises a hyperkalaemia alert",
    use: drugPair(RAAS, RAAS_RULE),
    search: {
      shape: "members",
      terms: [
        "Lisinopril",
        "Enalapril",
        "Ramipril",
        "Captopril",
        "Perindopril",
        "Benazepril",
        "Quinapril",
        "Losartan",
        "Valsartan",
        "Irbesartan",
        "Candesartan",
        "Olmesartan",
        "Telmisartan",
      ],
    },
  },
  {
    name: POTASSIUM,
    wave: 1,
    rank: 12,
    vocabulary: "RxNorm",
    consumer_label: "Safety alert: drug pair rule 9",
    consumer_file: ALERTS_FILE,
    purpose:
      "Drug pair rule 9 (partner set): potassium salts and potassium-sparing diuretics with an ACE inhibitor or ARB",
    use: drugPair(POTASSIUM, RAAS_RULE),
    search: {
      shape: "members",
      terms: [
        "Potassium chloride",
        "Potassium citrate",
        "Potassium bicarbonate",
        "Potassium gluconate",
        "Spironolactone",
        "Eplerenone",
        "Amiloride",
        "Triamterene",
      ],
    },
  },
  {
    name: RENAL,
    wave: 1,
    rank: 13,
    vocabulary: "RxNorm",
    consumer_label: "Safety alert: drug-condition rule 11",
    consumer_file: ALERTS_FILE,
    purpose:
      "Drug-condition rule 11: a renally cleared drug in a patient with chronic kidney disease prompts a dose adjustment",
    use: drugCondition(RENAL, {
      rule_key: "rule11-renal-dose-ckd",
      message:
        "⚠ Renal Dose Adjustment — renally cleared drug in a patient with chronic kidney disease: check creatinine clearance and adjust the dose or choose an alternative",
      severity: "HIGH",
      kind: "Clinical-Acuity",
      rule_order: 11,
    }),
    search: {
      shape: "members",
      terms: [
        "Enoxaparin",
        "Apixaban",
        "Rivaroxaban",
        "Dabigatran",
        "Vancomycin",
        "Cefepime",
        "Piperacillin",
        "Tazobactam",
        "Levofloxacin",
        "Gabapentin",
        "Metformin",
      ],
    },
  },
  {
    // NSAIDs are listed here too (the inventory counted them as the commonest nephrotoxins ordered).
    name: NEPHROTOXIC,
    wave: 1,
    rank: 14,
    vocabulary: "RxNorm",
    consumer_label: "Safety alert: drug-condition rule 10",
    consumer_file: ALERTS_FILE,
    purpose:
      "Drug-condition rule 10: a nephrotoxic drug in a patient with chronic kidney disease raises an alert",
    use: drugCondition(NEPHROTOXIC, {
      rule_key: "rule10-nephrotoxic-ckd",
      message:
        "⚠ Nephrotoxic Drug in Chronic Kidney Disease — avoid if possible; otherwise monitor creatinine and drug levels and keep the patient hydrated",
      severity: "HIGH",
      kind: "Clinical-Acuity",
      rule_order: 10,
    }),
    search: {
      shape: "members",
      terms: [
        "Vancomycin",
        "Gentamicin",
        "Tobramycin",
        "Amikacin",
        "Amphotericin B",
        "Acyclovir",
        "Polymyxin B",
        "Colistin",
        "Tacrolimus",
        "Cyclosporine",
        "Ibuprofen",
        "Naproxen",
        "Ketorolac",
        "Diclofenac",
        "Indomethacin",
        "Meloxicam",
        "Celecoxib",
      ],
    },
  },
  {
    // Live codes only on patients.snomed_codes (74 patients); the CDS watcher reads it now.
    name: "SPEHR Acute Coronary Syndrome",
    wave: 1,
    rank: 15,
    vocabulary: "SNOMED CT",
    consumer_label: "CDS order set: ACS",
    consumer_file: CDS_FILE,
    purpose: "Order-set trigger: an acute coronary syndrome diagnosis suggests the ACS order set",
    use: {
      use_type: "order_set_trigger",
      consumer: CDS,
      value_set_name: "SPEHR Acute Coronary Syndrome",
      config: { order_set_id: "acs", findings_only: false },
    },
    search: {
      shape: "members",
      terms: ["Acute coronary syndrome", "Acute myocardial infarction", "Unstable angina"],
    },
  },
  {
    name: "SPEHR Febrile Neutropenia",
    wave: 1,
    rank: 16,
    vocabulary: "SNOMED CT",
    consumer_label: "CDS order set: infection workup",
    consumer_file: CDS_FILE,
    purpose: "Order-set trigger: febrile neutropenia suggests the infection-workup order set",
    use: {
      use_type: "order_set_trigger",
      consumer: CDS,
      value_set_name: "SPEHR Febrile Neutropenia",
      config: { order_set_id: "infection-workup", findings_only: false },
    },
    search: { shape: "one_root", terms: ["Febrile neutropenia", "Neutropenic fever"] },
  },
  {
    // 59282003 is also in High-Acuity ED Presentations (rule 3): a PE patient gets both alerts, as for stroke.
    name: "SPEHR Acute Pulmonary Embolism",
    wave: 1,
    rank: 17,
    vocabulary: "SNOMED CT",
    consumer_label: "Safety alert: condition rule 12",
    consumer_file: ALERTS_FILE,
    purpose:
      "Condition alert rule 12: acute pulmonary embolism as a current diagnosis starts the PE pathway",
    use: {
      use_type: "condition_alert",
      consumer: ALERTS,
      value_set_name: "SPEHR Acute Pulmonary Embolism",
      config: {
        rule_key: "rule12-pulmonary-embolism",
        message:
          "🔴 Acute Pulmonary Embolism — assess haemodynamic stability, start anticoagulation unless contraindicated, CTPA pathway",
        severity: "CRITICAL",
        kind: "Clinical-Acuity",
        rule_order: 12,
        set_order: 1,
      },
    },
    search: { shape: "one_root", terms: ["Pulmonary embolism"] },
  },
];

const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The catalogue order a dependency row stands for (same consumer and name), or null. Pure. */
export function catalogueOrderFor(
  consumer: unknown,
  valueSetName: unknown,
  catalogue: readonly CatalogueOrder[] = USE_CATALOGUE,
): CatalogueOrder | null {
  const c = String(consumer ?? "");
  const n = norm(valueSetName);
  return catalogue.find((o) => o.use.consumer === c && norm(o.name) === n) ?? null;
}

/** The use a dependency row should carry on its brief (from the catalogue), or null. Pure. */
export function catalogueUseFor(
  dep: { consumer?: unknown; value_set_name?: unknown },
  catalogue: readonly CatalogueOrder[] = USE_CATALOGUE,
): UseSpec | null {
  const o = catalogueOrderFor(dep.consumer, dep.value_set_name, catalogue);
  return o ? { ...o.use, config: { ...o.use.config } } : null;
}
