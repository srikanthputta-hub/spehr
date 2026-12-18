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
 *
 * Wave 2, step 1 (docs/use-catalogue/wave2.md, branch claude/wave2-catalogue: the STRONG items that work on import
 * with an existing use kind). The three that still need authoring are orders here, ranked after wave 1 (wave 2,
 * ranks 18-20): the duplicate inhaled-anticholinergic rule 13, the UTI order-set trigger, and the non-aspirin NSAID x
 * ACE inhibitor/ARB rule 15 (its partner is the wave 1 RAAS order above, not a second order: a set carries one
 * drug_pair_alert row, and RAAS's already carries rule 9). The three on already-published sets (CAP order-set
 * trigger, duplicate anticoagulation rule 14, anticoagulant x ischaemic stroke rule 16) are bound by migration
 * (20261216120000_wave2_bind_published.sql); their uses are exported below so the tests check them against the SQL.
 *
 * Wave 2, step 2: the six LOINC lab order panels (ranks 21-26), each an `order_panel` use for "Physician Order
 * Panels" (src/components/physician/OrderPanelPicker.tsx). Their search terms are LOINC CODES, one per analyte: the
 * content author looks each one up as that exact code in UMLS (source LNC) and checks it is active, so a panel holds
 * one code per test (the picker inserts one lab order per member) instead of every specimen/method variant a word
 * search returns. Every code the live lab orders carry for these tests is in its panel (lactate 2524-7, BNP 30934-4,
 * D-dimer 48065-7, ...: LAB_PANEL_LIVE_CODES, checked by the tests); the rest are the standard panel components.
 * The orders are placed with lookup_mode "lab", so the author writes LOINC.
 *
 * Wave 2, step 3: care gaps and data-defined order sets (ranks 27-34).
 *   - `care_gap` (consumer "Care Gaps", src/lib/care-gaps.ts): a current diagnosis with no order from another set in a
 *     look-back window. The row belongs to the EXPECTED set, so the order for that set carries it: SPEHR Statins
 *     (ACS without a statin), SPEHR Hemoglobin A1c Tests (type 2 diabetes without an HbA1c), SPEHR Cardiac Troponin
 *     Tests (ACS without a troponin), SPEHR Serum Lactate Tests (a sepsis indicator without a lactate). The condition
 *     sets are published (Type 2 diabetes mellitus, Sepsis Indicators) or a wave 1 order (SPEHR Acute Coronary
 *     Syndrome). The LOINC test lists are code terms, as the panels.
 *   - `order_set_suggestion` (consumer "CDS Order Sets"): an order set as data, carried by the diagnosis set that
 *     triggers it. The four diagnosis sets that still need authoring are orders here (AF with rapid ventricular
 *     response, acute exacerbation of COPD, GI haemorrhage, anaphylaxis). Every item is a code the app can order:
 *     the formulary (formulary_catalog, seeded by 20261207170000_formulary_seed.sql), the lab LOINC map
 *     (src/lib/lab-loinc-map.ts) or the radiology catalogue (RadiologyOrderPanel.tsx), or a nursing instruction.
 *   - Uses a catalogue order cannot carry (a set carries one use per consumer and kind, and the sets below are published
 *     or are wave 1 orders whose use is another kind) are seeded by 20261217110000_wave2_care_gaps_seed.sql:
 *     WAVE2_STEP3_SEEDED_USES (stroke without a statin, AF without an anticoagulant, and the stroke, DKA/HHS and PE
 *     order sets). They stay silent until every set they name is published.
 *
 * Wave 3, step 1 (docs/use-catalogue/wave3.md, branch claude/wave3-catalogue: operations; existing kinds only), ranks
 * 35-40, after every earlier order, under the unchanged cap:
 *   - `cohort_tile` "Readmission Risk" (consumer "Cohort Counts Strip"): SPEHR Readmission Risk Conditions (HRRP),
 *     adopting the draft HRRP packet. The tile now also reads patients.snomed_codes (AMI/ACS and pneumonia live there).
 *   - `care_gap`: one care_gap row may now carry several gaps (`gaps`; structural gap 1,
 *     20261218100000_value_set_uses_care_gap_gaps.sql), so each new drug set carries every gap it is expected in:
 *     SPEHR Beta Blockers (heart failure; ACS), SPEHR Antiplatelet Agents (ACS; ischaemic stroke: the stroke row
 *     already carries the statin gap), SPEHR P2Y12 Inhibitors (ACS), SPEHR Mineralocorticoid Receptor Antagonists
 *     (heart failure). SPEHR VTE Risk Conditions is a condition set: its row is the VTE prophylaxis gap with the
 *     published Anticoagulants as the expected set. The drug lists are RxNorm ingredients (checked on RxNav
 *     2026-12-18; the author looks each up in UMLS as usual).
 *   - Gaps whose sets both exist already (heart failure without an ACE inhibitor/ARB; COPD without a maintenance
 *     inhaler) are seeded by 20261218110000_wave3_care_gaps_seed.sql: WAVE3_SEEDED_USES.
 *
 * Wave 4, step 1 (docs/use-catalogue/wave4.md, branch claude/wave4-catalogue: finance, coding, quality and population
 * health; existing kinds only, nothing that changes an invoice, a charge line, a billing code or a total), ranks 41-42:
 *   - `care_gap`: SPEHR Systemic Antibiotics (RxNorm) carries two gaps: suspected sepsis (the published Sepsis
 *     Indicators) and community-acquired pneumonia (the published SPEHR Community Acquired Pneumonia) with no
 *     antibiotic ordered. SPEHR Blood Culture Procedures (CPT 87040, the code procedures.cpt_code carries) carries
 *     suspected sepsis with no blood culture; care-gaps.ts reads procedures for a CPT expected set (by the set's
 *     vocabulary, not its name). It is the first CPT catalogue order: `vocabulary` now also allows "ICD-10-CM" and
 *     "CPT", placed with lookup mode "icd10" / "cpt" (catalogue-orders.ts lookupModeOf), and a CPT search term that is a
 *     code ("87040") is looked up as that exact code, as a LOINC code term is. An ICD-10-CM order must say "ICD-10" in
 *     its name (catalogueVocabularyProblem): a name that says "CT" is otherwise read as CPT. No ICD-10-CM order and no
 *     billing or claim-edit order is placed.
 *   - Seeded by 20261218130000_wave4_care_gaps_cohort_tiles_seed.sql (WAVE4_SEEDED_USES): type 2 diabetes without a
 *     statin (owned by the published Type 2 diabetes mellitus; SPEHR Statins is the wave 2 order), and six registry
 *     tiles on the Cohort Counts Strip: COPD, diabetes, stroke and AF (published sets), heart failure and cancer (wave 1
 *     orders; the strip hides a tile until its set is published).
 *
 * Wave 3, step 2 (docs/use-catalogue/wave3.md: the PROPOSED kinds, structural gaps 5 and 7): four operations kinds,
 * follow_up_rule, discharge_instruction, nursing_task and board_alert (operations-uses.ts). Every set they use exists
 * already (published, or a wave 1 / wave 3 order whose own use is another kind), so there is no new order: the rows are
 * seeded by 20261218150000_wave3_operations_uses_seed.sql (WAVE3_STEP2_SEEDED_USES). Aspiration precautions use the
 * published SPEHR Ischemic Stroke rather than a new "SPEHR Aspiration Risk Conditions" order.
 */

import type { UseSpec } from "./value-set-uses.ts";

export type CatalogueSearch = { terms: string[]; shape: "one_root" | "members" };

export type CatalogueOrder = {
  /** The dependency name the consumer binds (also the brief's title). Equal to `use.value_set_name`. */
  name: string;
  wave: number;
  /** Rank within the wave (lower is placed first). */
  rank: number;
  /**
   * The code system the set is authored in. ICD-10-CM and CPT orders are placed with lookup mode "icd10" / "cpt"; an
   * ICD-10-CM order must say "ICD-10" in its name (catalogue-orders.ts catalogueVocabularyProblem).
   */
  vocabulary: "SNOMED CT" | "RxNorm" | "LOINC" | "ICD-10-CM" | "CPT";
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
const ANTICHOLINERGIC = "SPEHR Inhaled Anticholinergic Bronchodilators";
const NSAID = "SPEHR Non-Aspirin NSAIDs";
const UTI = "SPEHR Urinary Tract Infection";
/** Published sets the wave 2 migration binds (no authoring). */
export const ANTICOAGULANTS = "Anticoagulants";
const STROKE = "SPEHR Ischemic Stroke";
const CAP = "SPEHR Community Acquired Pneumonia";

export const PANELS = "Physician Order Panels";
export const CARE_GAPS = "Care Gaps";
const CARE_GAPS_FILE = "src/lib/care-gaps.ts";
export const STATINS = "SPEHR Statins";
const ACS = "SPEHR Acute Coronary Syndrome";
const T2DM = "Type 2 diabetes mellitus";
const SEPSIS = "Sepsis Indicators";
const AF = "SPEHR Atrial Fibrillation";
const DKA = "SPEHR Hyperglycemic Crisis";
const PE = "SPEHR Acute Pulmonary Embolism";
const PANELS_FILE = "src/components/physician/OrderPanelPicker.tsx";

/* Wave 3 */
const COHORT = "Cohort Counts Strip";
const COHORT_FILE = "src/hooks/useCohortCounts.ts";
export const HRRP = "SPEHR Readmission Risk Conditions (HRRP)";
const HF = "SPEHR Heart Failure";
const COPD = "COPD";
export const BETA_BLOCKERS = "SPEHR Beta Blockers";
export const ANTIPLATELETS = "SPEHR Antiplatelet Agents";
export const P2Y12 = "SPEHR P2Y12 Inhibitors";
export const MRA = "SPEHR Mineralocorticoid Receptor Antagonists";
export const VTE_RISK = "SPEHR VTE Risk Conditions";

/* Wave 4 */
export const ANTIBIOTICS = "SPEHR Systemic Antibiotics";
export const BLOOD_CULTURES = "SPEHR Blood Culture Procedures";
const MALIGNANCY = "SPEHR Malignant Neoplastic Disease";

/**
 * LOINC codes in live lab_orders / lab_results for each panel's tests (read-only SELECT on 2026-12-16). A panel must
 * hold every one of them so an imported set matches the live data.
 */
export const LAB_PANEL_LIVE_CODES: Record<string, string[]> = {
  "SPEHR Basic Metabolic Panel": ["2160-0", "2345-7", "2823-3", "2951-2", "3094-0", "17861-6"],
  "SPEHR Complete Blood Count": ["6690-2", "718-7", "777-3", "751-8"],
  "SPEHR Cardiac Markers": ["10839-9", "2157-6", "30934-4"],
  "SPEHR Lactate and Inflammatory Markers": ["2524-7", "33959-8", "1988-5", "4537-7"],
  "SPEHR Coagulation Panel": ["6301-6", "5902-2", "48065-7"],
  "SPEHR Arterial Blood Gas": ["2744-1", "2019-8", "2703-7"],
};

const panel = (
  name: string,
  rank: number,
  label: string,
  category: string,
  order: number,
  description: string,
  codes: Array<[string, string]>,
): CatalogueOrder => ({
  name,
  wave: 2,
  rank,
  vocabulary: "LOINC",
  consumer_label: `Lab order panel: ${label}`,
  consumer_file: PANELS_FILE,
  purpose: `Lab order panel "${label}": one click orders one lab test per member (${codes.map((c) => c[1]).join(", ")})`,
  use: {
    use_type: "order_panel",
    consumer: PANELS,
    value_set_name: name,
    config: { label, description, category, order, max_members: 25 },
  },
  search: { shape: "members", terms: codes.map((c) => c[0]) },
});

/* ------------------------------------------------------------------ */
/*  Wave 2, step 3: order sets as data                                 */
/* ------------------------------------------------------------------ */

type Item = {
  kind: "lab" | "med" | "imaging" | "nursing";
  code?: string;
  display: string;
  dose?: string;
  route?: string;
  frequency?: string;
  priority?: string;
};
const lab = (code: string, display: string, priority = "STAT"): Item => ({
  kind: "lab",
  code,
  display,
  priority,
});
const med = (
  code: string,
  display: string,
  dose: string,
  route: string,
  frequency: string,
): Item => ({ kind: "med", code, display, dose, route, frequency });
const imaging = (code: string, display: string, priority = "STAT"): Item => ({
  kind: "imaging",
  code,
  display,
  priority,
});
const nursing = (display: string): Item => ({ kind: "nursing", display });

/**
 * The seven data-defined order sets of the inventory, by order_set_id: label, severity and items (<= 12). Codes are
 * from the formulary (RxNorm), the lab LOINC map and the radiology catalogue only (a test checks each against them).
 * Not orderable in the app and so left out: ABG, tryptase, type and screen, TSH, magnesium, CT pulmonary angiogram
 * (CT chest stands in), echocardiogram.
 */
export const DATA_ORDER_SETS: Record<
  string,
  { label: string; severity: "critical" | "red" | "amber"; items: Item[] }
> = {
  "acute-ischemic-stroke": {
    label: "🔴 Acute Ischaemic Stroke — stroke order set suggested",
    severity: "red",
    items: [
      imaging("169069000", "CT head without contrast"),
      imaging("241601008", "MRI brain", "Routine"),
      lab("2345-7", "Glucose"),
      lab("6301-6", "INR"),
      lab("777-3", "Platelet count"),
      lab("10839-9", "Troponin I", "Routine"),
      med("1191", "Aspirin once haemorrhage is excluded", "325 mg", "PO", "once"),
      med("83367", "Atorvastatin", "80 mg", "PO", "nightly"),
      med(
        "6185",
        "Labetalol if BP above 185/110 before thrombolysis",
        "20 mg",
        "IV",
        "once, may repeat",
      ),
      nursing("Bedside swallow screen before anything by mouth"),
      nursing("Neuro checks and NIHSS every hour"),
    ],
  },
  "af-rapid-ventricular-response": {
    label: "🔴 AF with Rapid Ventricular Response — rate-control order set suggested",
    severity: "red",
    items: [
      med("3443", "Diltiazem over 2 minutes (rate control)", "20 mg", "IV", "once"),
      med(
        "6918",
        "Metoprolol if diltiazem is unsuitable",
        "5 mg",
        "IV",
        "every 5 min, up to 3 doses",
      ),
      lab("2823-3", "Potassium"),
      lab("10839-9", "Troponin I"),
      lab("2160-0", "Creatinine"),
      imaging("399208008", "Chest X-ray", "Routine"),
      med(
        "1364430",
        "Apixaban if CHA2DS2-VASc is 2 or more and no contraindication",
        "5 mg",
        "PO",
        "twice daily",
      ),
      nursing("Continuous cardiac monitoring"),
      nursing("12-lead ECG now and after rate control"),
    ],
  },
  "copd-exacerbation": {
    label: "⚠ COPD Exacerbation — order set suggested",
    severity: "amber",
    items: [
      med("435", "Albuterol nebulised", "2.5 mg", "Inhaled", "every 4 h"),
      med("7213", "Ipratropium nebulised", "0.5 mg", "Inhaled", "every 6 h"),
      med("8640", "Prednisone for 5 days", "40 mg", "PO", "daily"),
      med("18631", "Azithromycin if sputum is purulent", "500 mg", "PO", "daily"),
      imaging("399208008", "Chest X-ray"),
      lab("6690-2", "WBC count", "Routine"),
      lab("2028-9", "Bicarbonate (CO2)", "Routine"),
      nursing("Controlled oxygen: target SpO2 88-92%"),
    ],
  },
  "dka-hhs": {
    label: "🔴 DKA / HHS — insulin-infusion order set suggested",
    severity: "red",
    items: [
      med("9863", "Sodium chloride 0.9% bolus", "1000 mL", "IV", "over 1 h"),
      med(
        "253182",
        "Insulin regular infusion once potassium is 3.3 or above",
        "0.1 units/kg/h",
        "IV",
        "continuous",
      ),
      med(
        "8591",
        "Potassium chloride in fluids when potassium is below 5.0",
        "20 mEq",
        "IV",
        "per protocol",
      ),
      lab("2345-7", "Glucose"),
      lab("2823-3", "Potassium"),
      lab("2951-2", "Sodium"),
      lab("2028-9", "Bicarbonate (CO2)"),
      lab("2160-0", "Creatinine"),
      nursing("Hourly capillary glucose and strict fluid balance"),
      nursing("Add dextrose to the fluids when glucose falls below 250 mg/dL"),
    ],
  },
  "pulmonary-embolism": {
    label: "🔴 Acute Pulmonary Embolism — PE order set suggested",
    severity: "red",
    items: [
      imaging("169070004", "CT chest (pulmonary angiogram protocol)"),
      lab("10839-9", "Troponin I"),
      lab("30934-4", "BNP"),
      lab("6301-6", "INR"),
      lab("777-3", "Platelet count"),
      lab("2160-0", "Creatinine"),
      med("67108", "Enoxaparin treatment dose", "1 mg/kg", "SubQ", "every 12 h"),
      med(
        "5224",
        "Heparin bolus then infusion if thrombolysis may be needed",
        "60 units/kg",
        "IV",
        "bolus",
      ),
      nursing("Continuous SpO2 and blood pressure monitoring"),
    ],
  },
  "gi-bleed": {
    label: "🔴 GI Bleed — order set suggested",
    severity: "red",
    items: [
      lab("718-7", "Hemoglobin"),
      lab("777-3", "Platelet count"),
      lab("6301-6", "INR"),
      lab("3094-0", "Blood urea nitrogen"),
      lab("2160-0", "Creatinine"),
      med("40790", "Pantoprazole", "40 mg", "IV", "every 12 h"),
      med("9863", "Sodium chloride 0.9%", "1000 mL", "IV", "bolus"),
      nursing("Two large-bore IV cannulae"),
      nursing("Hold anticoagulants and antiplatelets; review with the team"),
      nursing("Repeat haemoglobin every 6 h"),
    ],
  },
  anaphylaxis: {
    label: "🔴 Anaphylaxis — emergency order set suggested",
    severity: "critical",
    items: [
      med(
        "3992",
        "Epinephrine 1 mg/mL into the anterolateral thigh",
        "0.5 mg",
        "IM",
        "every 5 min as needed",
      ),
      med("9863", "Sodium chloride 0.9% bolus", "1000 mL", "IV", "stat"),
      med("3498", "Diphenhydramine", "50 mg", "IV", "once"),
      med("4278", "Famotidine", "20 mg", "IV", "once"),
      med("6902", "Methylprednisolone", "125 mg", "IV", "once"),
      med("435", "Albuterol nebulised for bronchospasm", "2.5 mg", "Inhaled", "as needed"),
      nursing("Lie flat with legs raised; high-flow oxygen"),
      nursing("Observe for at least 6 h for a biphasic reaction"),
    ],
  },
};

/** The order_set_suggestion use for one data order set, carried by `setName` (its trigger). */
export function orderSetSuggestionUse(setName: string, orderSetId: string): UseSpec {
  const d = DATA_ORDER_SETS[orderSetId];
  return {
    use_type: "order_set_suggestion",
    consumer: CDS,
    value_set_name: setName,
    config: {
      order_set_id: orderSetId,
      label: d.label,
      severity: d.severity,
      findings_only: false,
      items: d.items.map((i) => ({ ...i })),
    },
  };
}

function orderSetOrder(
  name: string,
  rank: number,
  orderSetId: string,
  terms: string[],
): CatalogueOrder {
  return {
    name,
    wave: 2,
    rank,
    vocabulary: "SNOMED CT",
    consumer_label: `CDS order set: ${orderSetId}`,
    consumer_file: CDS_FILE,
    purpose: `Order-set suggestion: this diagnosis suggests the "${orderSetId}" order set (defined as data on the use)`,
    use: orderSetSuggestionUse(name, orderSetId),
    search: { shape: "one_root", terms },
  };
}

function careGapOrder(
  name: string,
  rank: number,
  vocabulary: "RxNorm" | "LOINC" | "SNOMED CT" | "CPT",
  config: Record<string, unknown>,
  search: CatalogueSearch,
  wave = 2,
): CatalogueOrder {
  const gaps = [config, ...((config.gaps as Array<Record<string, unknown>> | undefined) ?? [])];
  const isCondition = config.condition_set === name;
  return {
    name,
    wave,
    rank,
    vocabulary,
    consumer_label: `Care gap: ${gaps.map((g) => String(g.gap_key)).join(", ")}`,
    consumer_file: CARE_GAPS_FILE,
    purpose: isCondition
      ? `Care gap: a diagnosis in this set with no order from ${String(config.expected_set)} in ${String(config.lookback_days)} days raises a CDS suggestion and a Preventive / Screening row`
      : `Care gap: ${gaps.map((g) => String(g.condition_set)).join(" or ")} with no order from this set in ${String(config.lookback_days)} days raises a CDS suggestion and a Preventive / Screening row`,
    use: {
      use_type: "care_gap",
      consumer: CARE_GAPS,
      value_set_name: name,
      config: JSON.parse(JSON.stringify(config)),
    },
    search,
  };
}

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

const ANTICHOLINERGIC_RULE = {
  rule_key: "rule13-duplicate-anticholinergic",
  message:
    "⚠ Duplicate Anticholinergic Bronchodilator — two different inhaled antimuscarinics are active together: hold the long-acting one while nebulised ipratropium is used; watch for urinary retention and tachycardia",
  severity: "HIGH",
  kind: "Drug-Drug",
  a_set: ANTICHOLINERGIC,
  b_set: ANTICHOLINERGIC,
  rule_order: 13,
};
const NSAID_RAAS_RULE = {
  rule_key: "rule15-nsaid-raas-aki",
  message:
    "⚠ Kidney Injury Risk — NSAID with an ACE inhibitor or ARB: avoid if possible, otherwise check creatinine and potassium within 48 h; adding a diuretic makes the 'triple whammy'",
  severity: "HIGH",
  kind: "Drug-Drug",
  a_set: NSAID,
  b_set: RAAS,
  rule_order: 15,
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
  {
    // One set, both sides of the pair (as QT): two DIFFERENT inhaled antimuscarinics. Keep the codes in live use
    // (tiotropium 69120, ipratropium 1309404, a precise-ingredient code). Glycopyrronium also comes as an injection
    // (an anaesthetic antisialagogue): for it keep the inhaled products only, not the ingredient.
    name: ANTICHOLINERGIC,
    wave: 2,
    rank: 18,
    vocabulary: "RxNorm",
    consumer_label: "Safety alert: drug pair rule 13",
    consumer_file: ALERTS_FILE,
    purpose:
      "Drug pair rule 13: two different inhaled anticholinergic bronchodilators active together are duplicate therapy",
    use: drugPair(ANTICHOLINERGIC, ANTICHOLINERGIC_RULE),
    search: {
      shape: "members",
      terms: [
        "Tiotropium",
        "Ipratropium",
        "Umeclidinium",
        "Aclidinium",
        "Glycopyrronium",
        "Revefenacin",
      ],
    },
  },
  {
    // Live codes 45816000 (pyelonephritis) and 36689008 (acute pyelonephritis). A list of roots, not one: whether
    // pyelonephritis sits under 68566005 is for the author to confirm. Infective cystitis, not "Cystitis" (that root
    // also holds interstitial and radiation cystitis, which need no infection workup).
    name: UTI,
    wave: 2,
    rank: 19,
    vocabulary: "SNOMED CT",
    consumer_label: "CDS order set: infection workup",
    consumer_file: CDS_FILE,
    purpose: "Order-set trigger: a urinary tract infection suggests the infection-workup order set",
    use: {
      use_type: "order_set_trigger",
      consumer: CDS,
      value_set_name: UTI,
      config: { order_set_id: "infection-workup", findings_only: false },
    },
    search: {
      shape: "members",
      terms: [
        "Urinary tract infectious disease",
        "Acute urinary tract infection",
        "Infective cystitis",
        "Acute cystitis",
        "Pyelonephritis",
        "Acute pyelonephritis",
      ],
    },
  },
  {
    // Aspirin is deliberately left out: the published "NSAIDs" set holds aspirin 1191 (cardioprotective 325 mg on
    // every ACS patient), so it cannot be the partner of an ACE inhibitor/ARB rule. The partner is the wave 1 RAAS
    // order; this row alone carries rule 15 and it fires once both sets are published.
    name: NSAID,
    wave: 2,
    rank: 20,
    vocabulary: "RxNorm",
    consumer_label: "Safety alert: drug pair rule 15",
    consumer_file: ALERTS_FILE,
    purpose:
      "Drug pair rule 15: a non-aspirin NSAID with an ACE inhibitor or ARB raises an acute kidney injury alert",
    use: drugPair(NSAID, NSAID_RAAS_RULE),
    search: {
      shape: "members",
      terms: [
        "Ibuprofen",
        "Naproxen",
        "Ketorolac",
        "Diclofenac",
        "Meloxicam",
        "Celecoxib",
        "Indomethacin",
        "Ketoprofen",
        "Etodolac",
        "Nabumetone",
        "Piroxicam",
        "Sulindac",
      ],
    },
  },
  panel(
    "SPEHR Basic Metabolic Panel",
    21,
    "Basic Metabolic Panel",
    "Chemistry",
    10,
    "Sodium, potassium, chloride, bicarbonate, BUN, creatinine, glucose, calcium",
    [
      ["2951-2", "sodium"],
      ["2823-3", "potassium"],
      ["2075-0", "chloride"],
      ["2028-9", "bicarbonate"],
      ["3094-0", "urea nitrogen"],
      ["2160-0", "creatinine"],
      ["2345-7", "glucose"],
      ["17861-6", "calcium"],
    ],
  ),
  panel(
    "SPEHR Complete Blood Count",
    22,
    "Complete Blood Count",
    "Hematology",
    20,
    "WBC, haemoglobin, haematocrit, platelets, absolute neutrophils",
    [
      ["6690-2", "WBC"],
      ["718-7", "haemoglobin"],
      ["4544-3", "haematocrit"],
      ["777-3", "platelets"],
      ["751-8", "absolute neutrophils"],
    ],
  ),
  // One troponin and one natriuretic peptide (the codes ordered live), not every variant.
  panel(
    "SPEHR Cardiac Markers",
    23,
    "Cardiac Markers",
    "Cardiac",
    30,
    "Troponin I, CK, CK-MB, BNP: ACS and heart-failure workup",
    [
      ["10839-9", "troponin I"],
      ["2157-6", "creatine kinase"],
      ["13969-1", "CK-MB"],
      ["30934-4", "BNP"],
    ],
  ),
  panel(
    "SPEHR Lactate and Inflammatory Markers",
    24,
    "Lactate and Inflammatory Markers",
    "Inflammatory",
    40,
    "Serum lactate, procalcitonin, CRP, ESR: sepsis workup",
    [
      ["2524-7", "lactate"],
      ["33959-8", "procalcitonin"],
      ["1988-5", "C-reactive protein"],
      ["4537-7", "ESR"],
    ],
  ),
  panel(
    "SPEHR Coagulation Panel",
    25,
    "Coagulation Panel",
    "Coagulation",
    50,
    "PT, INR, aPTT, fibrinogen, D-dimer",
    [
      ["5902-2", "prothrombin time"],
      ["6301-6", "INR"],
      ["14979-9", "aPTT"],
      ["3255-7", "fibrinogen"],
      ["48065-7", "D-dimer"],
    ],
  ),
  panel(
    "SPEHR Arterial Blood Gas",
    26,
    "Arterial Blood Gas",
    "Blood Gas",
    60,
    "Arterial pH, pCO2, pO2, bicarbonate, O2 saturation",
    [
      ["2744-1", "arterial pH"],
      ["2019-8", "arterial pCO2"],
      ["2703-7", "arterial pO2"],
      ["1960-4", "arterial bicarbonate"],
      ["2708-6", "arterial O2 saturation"],
    ],
  ),
  careGapOrder(
    STATINS,
    27,
    "RxNorm",
    {
      gap_key: "statin-acs",
      message:
        "No statin after acute coronary syndrome — start high-intensity atorvastatin 80 mg unless contraindicated (AMI core measure: statin at discharge)",
      severity: "MODERATE",
      condition_set: ACS,
      expected_set: STATINS,
      lookback_days: 365,
      rule_order: 10,
    },
    {
      shape: "members",
      terms: [
        "Atorvastatin",
        "Rosuvastatin",
        "Simvastatin",
        "Pravastatin",
        "Lovastatin",
        "Pitavastatin",
        "Fluvastatin",
      ],
    },
  ),
  careGapOrder(
    "SPEHR Hemoglobin A1c Tests",
    28,
    "LOINC",
    {
      gap_key: "hba1c-diabetes",
      message:
        "No HbA1c for a patient with diabetes — order an HbA1c unless one was done in the last 3 months",
      severity: "INFO",
      condition_set: T2DM,
      expected_set: "SPEHR Hemoglobin A1c Tests",
      lookback_days: 90,
      rule_order: 20,
    },
    { shape: "members", terms: ["4548-4", "17856-6", "41995-2", "4549-2", "59261-8"] },
  ),
  careGapOrder(
    "SPEHR Cardiac Troponin Tests",
    29,
    "LOINC",
    {
      gap_key: "troponin-acs",
      message:
        "No troponin for acute coronary syndrome — order a troponin now and repeat at 3-6 hours",
      severity: "HIGH",
      condition_set: ACS,
      condition_scope: "encounter",
      expected_set: "SPEHR Cardiac Troponin Tests",
      lookback_days: 3,
      rule_order: 30,
    },
    { shape: "members", terms: ["10839-9", "6598-7", "89579-7", "67151-1"] },
  ),
  careGapOrder(
    "SPEHR Serum Lactate Tests",
    30,
    "LOINC",
    {
      gap_key: "lactate-sepsis",
      message:
        "No lactate for suspected sepsis — measure serum lactate within 3 hours and repeat if above 2 mmol/L (SEP-1)",
      severity: "HIGH",
      condition_set: SEPSIS,
      condition_scope: "encounter",
      expected_set: "SPEHR Serum Lactate Tests",
      lookback_days: 2,
      rule_order: 40,
    },
    { shape: "members", terms: ["2524-7", "32693-4", "2518-9", "2519-7"] },
  ),
  orderSetOrder(
    "SPEHR Atrial Fibrillation with Rapid Ventricular Response",
    31,
    "af-rapid-ventricular-response",
    ["Atrial fibrillation with rapid ventricular response"],
  ),
  orderSetOrder("SPEHR Acute Exacerbation of COPD", 32, "copd-exacerbation", [
    "Acute exacerbation of chronic obstructive airways disease",
    "Acute exacerbation of chronic obstructive pulmonary disease",
  ]),
  orderSetOrder("SPEHR Gastrointestinal Hemorrhage", 33, "gi-bleed", [
    "Gastrointestinal hemorrhage",
  ]),
  orderSetOrder("SPEHR Anaphylaxis", 34, "anaphylaxis", ["Anaphylaxis"]),
  {
    // CMS HRRP cohorts. The draft packet (seeded in ICD-10 by admit-patient.ts) is adopted; the content is authored
    // in SNOMED CT (the tile matches conditions and patients.snomed_codes, both SNOMED). THA/TKA and CABG are
    // members as procedures; the data holds none today.
    name: HRRP,
    wave: 3,
    rank: 35,
    vocabulary: "SNOMED CT",
    consumer_label: "Cohort tile: Readmission Risk",
    consumer_file: COHORT_FILE,
    purpose:
      'Cohort tile "Admitted · Readmission Risk": admitted patients with a CMS HRRP condition (AMI, heart failure, pneumonia, COPD, THA/TKA, CABG)',
    use: {
      use_type: "cohort_tile",
      consumer: COHORT,
      value_set_name: HRRP,
      config: {
        tile_key: "readmission-risk",
        label: "Readmission Risk",
        subtitle: "CMS HRRP conditions value set",
        description:
          "acute MI, heart failure, pneumonia, COPD, elective hip/knee replacement, CABG",
        order: 20,
      },
    },
    search: {
      shape: "members",
      terms: [
        "Acute myocardial infarction",
        "Acute coronary syndrome",
        "Heart failure",
        "Pneumonia",
        "Community acquired pneumonia",
        "Chronic obstructive lung disease",
        "Acute exacerbation of chronic obstructive airways disease",
        "Total hip replacement",
        "Total knee replacement",
        "Coronary artery bypass graft",
      ],
    },
    adopts: ["cms-hospital-readmissions-reduction-program-hrrp-conditions-f4c83ff7"],
  },
  // The condition side of the VTE gap; the expected set is the published Anticoagulants (heparin 5224, enoxaparin
  // 67108). 30 days, not the core measure's 2: a medication order counts from when it was placed, so a 2-day window
  // would reopen the gap on day 3 for a patient on standing prophylaxis.
  careGapOrder(
    VTE_RISK,
    36,
    "SNOMED CT",
    {
      gap_key: "vte-prophylaxis",
      message:
        "VTE risk without anticoagulant prophylaxis — assess bleeding risk and start enoxaparin or heparin prophylaxis unless contraindicated (VTE-1)",
      severity: "MODERATE",
      condition_set: VTE_RISK,
      expected_set: ANTICOAGULANTS,
      lookback_days: 30,
      rule_order: 60,
    },
    {
      shape: "members",
      terms: [
        "Ischemic stroke",
        "Heart failure",
        "Sepsis",
        "Acute coronary syndrome",
        "Acute exacerbation of chronic obstructive airways disease",
        "Community acquired pneumonia",
        "Acute respiratory failure",
        "Malignant neoplasm of colon",
        "Malignant neoplasm of lung",
        "Malignant neoplasm of breast",
        "Malignant neoplasm of prostate",
        "Fracture of neck of femur",
      ],
    },
    3,
  ),
  careGapOrder(
    BETA_BLOCKERS,
    37,
    "RxNorm",
    {
      gap_key: "beta-blocker-hf",
      message:
        "Heart failure without a beta blocker — start carvedilol, metoprolol succinate or bisoprolol once euvolaemic unless contraindicated (guideline-directed therapy)",
      severity: "MODERATE",
      condition_set: HF,
      expected_set: BETA_BLOCKERS,
      lookback_days: 365,
      rule_order: 71,
      gaps: [
        {
          gap_key: "beta-blocker-acs",
          message:
            "No beta blocker after acute coronary syndrome — start an oral beta blocker within 24 hours unless there is heart failure, shock or bradycardia (AMI secondary prevention)",
          severity: "MODERATE",
          condition_set: ACS,
          expected_set: BETA_BLOCKERS,
          lookback_days: 365,
          rule_order: 14,
        },
      ],
    },
    {
      shape: "members",
      terms: [
        "Metoprolol",
        "Carvedilol",
        "Bisoprolol",
        "Atenolol",
        "Propranolol",
        "Nebivolol",
        "Labetalol",
      ],
    },
    3,
  ),
  careGapOrder(
    ANTIPLATELETS,
    38,
    "RxNorm",
    {
      gap_key: "antiplatelet-acs",
      message:
        "No antiplatelet for acute coronary syndrome — give aspirin 162-325 mg now unless contraindicated (AMI core measure: aspirin at arrival and discharge)",
      severity: "HIGH",
      condition_set: ACS,
      expected_set: ANTIPLATELETS,
      lookback_days: 365,
      rule_order: 12,
      gaps: [
        {
          gap_key: "antithrombotic-ischemic-stroke",
          message:
            "No antithrombotic after ischaemic stroke — start aspirin or clopidogrel once haemorrhage is excluded, or document the anticoagulant if one is indicated (stroke core measure STK-2)",
          severity: "MODERATE",
          condition_set: STROKE,
          expected_set: ANTIPLATELETS,
          lookback_days: 365,
          rule_order: 15,
        },
      ],
    },
    {
      shape: "members",
      terms: ["Aspirin", "Clopidogrel", "Prasugrel", "Ticagrelor", "Dipyridamole"],
    },
    3,
  ),
  careGapOrder(
    P2Y12,
    39,
    "RxNorm",
    {
      gap_key: "p2y12-acs",
      message:
        "No P2Y12 inhibitor after acute coronary syndrome — add clopidogrel, ticagrelor or prasugrel to aspirin (dual antiplatelet therapy) unless contraindicated",
      severity: "MODERATE",
      condition_set: ACS,
      expected_set: P2Y12,
      lookback_days: 365,
      rule_order: 13,
    },
    { shape: "members", terms: ["Clopidogrel", "Prasugrel", "Ticagrelor"] },
    3,
  ),
  // INFO: ejection fraction is not in the data, so HFrEF (where an MRA is indicated) cannot be told from HFpEF.
  careGapOrder(
    MRA,
    40,
    "RxNorm",
    {
      gap_key: "mra-hf",
      message:
        "Heart failure without a mineralocorticoid receptor antagonist — consider spironolactone or eplerenone if the ejection fraction is reduced and potassium and renal function allow",
      severity: "INFO",
      condition_set: HF,
      expected_set: MRA,
      lookback_days: 365,
      rule_order: 72,
    },
    { shape: "members", terms: ["Spironolactone", "Eplerenone", "Finerenone"] },
    3,
  ),
  // Systemic antibacterials, listed as ingredients (a class expansion can exceed the authoring's substance cap and
  // drop the drugs actually ordered: live orders are mostly penicillins, plus ceftriaxone, azithromycin and
  // metronidazole). 14 days, not SEP-1's 3 hours: a medication order counts from when it was placed, so a short window
  // would reopen the gap mid-course for a patient whose antibiotics were started on arrival.
  careGapOrder(
    ANTIBIOTICS,
    41,
    "RxNorm",
    {
      gap_key: "antibiotic-sepsis",
      message:
        "Suspected sepsis with no antibiotic ordered — give broad-spectrum IV antibiotics within 1 hour, after blood cultures (SEP-1)",
      severity: "HIGH",
      condition_set: SEPSIS,
      condition_scope: "encounter",
      expected_set: ANTIBIOTICS,
      lookback_days: 14,
      rule_order: 45,
      gaps: [
        {
          gap_key: "antibiotic-cap",
          message:
            "Community-acquired pneumonia with no antibiotic ordered — start empiric antibiotics (e.g. ceftriaxone plus azithromycin) within 4 hours of arrival",
          severity: "HIGH",
          condition_set: CAP,
          condition_scope: "encounter",
          expected_set: ANTIBIOTICS,
          lookback_days: 14,
          rule_order: 46,
        },
      ],
    },
    {
      shape: "members",
      terms: [
        "Penicillin G",
        "Penicillin V",
        "Amoxicillin",
        "Ampicillin",
        "Nafcillin",
        "Oxacillin",
        "Dicloxacillin",
        "Piperacillin",
        "Ticarcillin",
        "Carbenicillin",
        "Cefazolin",
        "Cephalexin",
        "Cefuroxime",
        "Ceftriaxone",
        "Ceftazidime",
        "Cefepime",
        "Meropenem",
        "Imipenem",
        "Ertapenem",
        "Aztreonam",
        "Vancomycin",
        "Linezolid",
        "Daptomycin",
        "Azithromycin",
        "Clarithromycin",
        "Doxycycline",
        "Levofloxacin",
        "Ciprofloxacin",
        "Moxifloxacin",
        "Metronidazole",
        "Clindamycin",
        "Gentamicin",
        "Sulfamethoxazole",
        "Trimethoprim",
      ],
    },
    4,
  ),
  // CPT 87040 (bacterial blood culture), the code every live blood culture carries in procedures.cpt_code (47 rows,
  // 2026-12-18). A code term: looked up as that exact CPT code, one member. 7 days: cultures are drawn on arrival and
  // a procedure counts from when it was performed.
  careGapOrder(
    BLOOD_CULTURES,
    42,
    "CPT",
    {
      gap_key: "blood-culture-sepsis",
      message:
        "Suspected sepsis with no blood cultures — draw two sets before the first antibiotic dose (SEP-1)",
      severity: "HIGH",
      condition_set: SEPSIS,
      condition_scope: "encounter",
      expected_set: BLOOD_CULTURES,
      lookback_days: 7,
      rule_order: 44,
    },
    { shape: "members", terms: ["87040"] },
    4,
  ),
];

/**
 * Wave 2 uses on ALREADY-PUBLISHED sets, bound by 20261216120000_wave2_bind_published.sql (the SQL holds the same rows;
 * the tests compare them). No order: nothing to author.
 *   - CAP: a second set for the infection-workup order set, read as bound to "CDS Order Sets".
 *   - Rule 14: two different anticoagulants. Rule 2 (bleeding risk) leaves that case to this rule while it exists
 *     (findBleedingConflict with nsaidOnly), so one pair of orders raises one alert, not two.
 *   - Rule 16: an anticoagulant while an ischaemic stroke is CURRENT: condition_scope "encounter" reads this
 *     encounter's active diagnoses and the admission codes on patients.snomed_codes (as the stroke condition alert,
 *     rule 5, does), not a stroke in the medical history.
 */
export const WAVE2_PUBLISHED_USES: readonly UseSpec[] = [
  {
    use_type: "order_set_trigger",
    consumer: CDS,
    value_set_name: CAP,
    config: { order_set_id: "infection-workup", findings_only: false },
  },
  drugPair(ANTICOAGULANTS, {
    rule_key: "rule14-duplicate-anticoagulant",
    message:
      "🔴 Duplicate Anticoagulation — two different anticoagulants are active: stop one unless this is a planned bridge; check platelets, haemoglobin and renal function",
    severity: "CRITICAL",
    kind: "Drug-Drug",
    a_set: ANTICOAGULANTS,
    b_set: ANTICOAGULANTS,
    rule_order: 14,
  }),
  {
    use_type: "drug_condition_alert",
    consumer: ALERTS,
    value_set_name: ANTICOAGULANTS,
    config: {
      rule_key: "rule16-anticoagulant-acute-stroke",
      message:
        "⚠ Anticoagulant in Acute Ischaemic Stroke — confirm no thrombolysis in the last 24 h and repeat imaging for haemorrhagic transformation; prefer prophylactic dosing early unless there is a clear indication",
      severity: "HIGH",
      kind: "Clinical-Acuity",
      drug_set: ANTICOAGULANTS,
      condition_set: STROKE,
      condition_scope: "encounter",
      rule_order: 16,
    },
  },
];

/**
 * Wave 2, step 3 uses no catalogue order can carry, seeded by 20261217110000_wave2_care_gaps_seed.sql (the SQL holds the
 * same rows; the tests compare them). Each is silent until every set it names is published.
 *   - Stroke without a statin: owned by the published SPEHR Ischemic Stroke (SPEHR Statins' own row is the ACS gap).
 *   - AF without an anticoagulant: owned by the published SPEHR Atrial Fibrillation; both sets are published.
 *   - The stroke, DKA/HHS and PE order sets: their sets are published (stroke) or wave 1 orders whose use is a
 *     condition alert (SPEHR Hyperglycemic Crisis, SPEHR Acute Pulmonary Embolism).
 */
export const WAVE2_STEP3_SEEDED_USES: readonly UseSpec[] = [
  {
    use_type: "care_gap",
    consumer: CARE_GAPS,
    value_set_name: STROKE,
    config: {
      gap_key: "statin-ischemic-stroke",
      message:
        "No statin after ischaemic stroke — start high-intensity atorvastatin unless contraindicated (stroke core measure: statin at discharge)",
      severity: "MODERATE",
      condition_set: STROKE,
      expected_set: STATINS,
      lookback_days: 365,
      rule_order: 11,
    },
  },
  {
    use_type: "care_gap",
    consumer: CARE_GAPS,
    value_set_name: AF,
    config: {
      gap_key: "anticoagulation-af",
      message:
        "Atrial fibrillation without an anticoagulant — calculate CHA2DS2-VASc and HAS-BLED; anticoagulate if the score is 2 or more and there is no contraindication",
      severity: "MODERATE",
      condition_set: AF,
      expected_set: ANTICOAGULANTS,
      lookback_days: 365,
      rule_order: 50,
    },
  },
  orderSetSuggestionUse(STROKE, "acute-ischemic-stroke"),
  orderSetSuggestionUse(DKA, "dka-hhs"),
  orderSetSuggestionUse(PE, "pulmonary-embolism"),
];

/**
 * Wave 3, step 1 care gaps whose sets both exist already (published or wave 1/2 orders), seeded by
 * 20261218110000_wave3_care_gaps_seed.sql (the SQL holds the same rows; the tests compare them). Each is silent until
 * both of its sets are published.
 *   - Heart failure without an ACE inhibitor/ARB: owned by SPEHR Heart Failure (a wave 1 order whose use is a chart
 *     chip; SPEHR ACE Inhibitors and ARBs' own order carries drug pair rule 9).
 *   - COPD without a maintenance inhaler: owned by the published COPD set (its use is a chart chip); the expected set
 *     is the wave 2 order SPEHR Inhaled Anticholinergic Bronchodilators (tiotropium).
 */
export const WAVE3_SEEDED_USES: readonly UseSpec[] = [
  {
    use_type: "care_gap",
    consumer: CARE_GAPS,
    value_set_name: HF,
    config: {
      gap_key: "acei-arb-hf",
      message:
        "Heart failure without an ACE inhibitor, ARB or ARNI — start one unless contraindicated (heart failure core measure: ACEI/ARB for LV systolic dysfunction)",
      severity: "MODERATE",
      condition_set: HF,
      expected_set: RAAS,
      lookback_days: 365,
      rule_order: 70,
    },
  },
  {
    use_type: "care_gap",
    consumer: CARE_GAPS,
    value_set_name: COPD,
    config: {
      gap_key: "maintenance-inhaler-copd",
      message:
        "COPD without a long-acting maintenance bronchodilator — start a long-acting antimuscarinic (tiotropium) before discharge and check inhaler technique",
      severity: "MODERATE",
      condition_set: COPD,
      expected_set: ANTICHOLINERGIC,
      lookback_days: 365,
      rule_order: 80,
    },
  },
];

const tile = (
  name: string,
  tileKey: string,
  label: string,
  description: string,
  order: number,
): UseSpec => ({
  use_type: "cohort_tile",
  consumer: COHORT,
  value_set_name: name,
  config: { tile_key: tileKey, label, subtitle: `${name} value set`, description, order },
});

/**
 * Wave 4, step 1 uses on sets that exist already, seeded by 20261218130000_wave4_care_gaps_cohort_tiles_seed.sql (the
 * SQL holds the same rows; the tests compare them).
 *   - Type 2 diabetes without a statin: owned by the published Type 2 diabetes mellitus (its HbA1c gap belongs to the
 *     HbA1c order; SPEHR Statins' own row is the ACS gap). Silent until SPEHR Statins is published. Age is not checked.
 *   - Registry tiles (consumer "Cohort Counts Strip", read by library name; admitted patients with an active condition
 *     or an admission code in the set): COPD, Type 2 diabetes mellitus, SPEHR Ischemic Stroke, SPEHR Atrial
 *     Fibrillation (published), SPEHR Heart Failure and SPEHR Malignant Neoplastic Disease (wave 1 orders whose own use
 *     is a chart chip; the strip shows their tiles once they are published). After High-Acuity (10) and Readmission
 *     Risk (20).
 */
export const WAVE4_SEEDED_USES: readonly UseSpec[] = [
  {
    use_type: "care_gap",
    consumer: CARE_GAPS,
    value_set_name: T2DM,
    config: {
      gap_key: "statin-diabetes",
      message:
        "Diabetes without a statin — start a moderate-intensity statin for age 40-75 unless contraindicated (HEDIS statin therapy for diabetes)",
      severity: "INFO",
      condition_set: T2DM,
      expected_set: STATINS,
      lookback_days: 365,
      rule_order: 21,
    },
  },
  tile(COPD, "copd-registry", "COPD", "COPD and acute exacerbations", 30),
  tile(T2DM, "diabetes-registry", "Diabetes", "type 2 diabetes with or without complications", 40),
  tile(STROKE, "stroke-cohort", "Stroke", "acute ischaemic stroke (stroke core measures)", 50),
  tile(AF, "af-registry", "AF", "atrial fibrillation, paroxysmal or persistent", 60),
  tile(HF, "hf-registry", "Heart Failure", "heart failure of any type", 70),
  tile(
    MALIGNANCY,
    "cancer-registry",
    "Oncology",
    "breast, colon, lung, prostate and other active cancers",
    80,
  ),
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

export const FOLLOW_UP = "Discharge Follow-Up";
export const DISCHARGE_INSTRUCTIONS = "Discharge Instructions";
export const NURSING_TASKS = "Nursing Board Tasks";
export const BOARD_ALERT = "Nursing Board Alert Pill";
const FALL_RISK = "SPEHR Fall Risk Conditions";
const FALL = "Fall";

const FALL_TASK = {
  task_key: "fall-precautions",
  label: "Fall precautions",
  due_hint: "Every shift: Morse scale, bed alarm, hourly rounding",
  order: 10,
};

/**
 * Wave 3, step 2 uses, seeded by 20261218150000_wave3_operations_uses_seed.sql (the SQL holds the same rows; the tests
 * compare them). Each is silent until its set is published (HRRP, SPEHR Heart Failure, SPEHR Fall Risk Conditions and
 * SPEHR Acute Coronary Syndrome are orders still being authored).
 *   - Discharge Follow-Up (follow_up_rule): HRRP conditions, a 7-day transitional-care visit; type 2 diabetes,
 *     endocrinology within 14 days; ischaemic stroke, neurology within 14 days. The shortest matching window wins.
 *   - Discharge Instructions (discharge_instruction): anticoagulant counselling (matched on medication orders: the set
 *     is RxNorm), heart-failure self-care, COPD inhalers and smoking cessation.
 *   - Nursing Board Tasks (nursing_task): fall precautions (SPEHR Fall Risk Conditions and the published Fall, one
 *     task key), aspiration precautions (SPEHR Ischemic Stroke).
 *   - Nursing Board Alert Pill (board_alert): the three coded pills the keyword match tried to find (sepsis, ACS,
 *     stroke), with the board's own labels and precedence.
 */
export const WAVE3_STEP2_SEEDED_USES: readonly UseSpec[] = [
  {
    use_type: "follow_up_rule",
    consumer: FOLLOW_UP,
    value_set_name: HRRP,
    config: {
      rule_key: "hrrp-transitional-care",
      label:
        "readmission-risk condition (AMI, heart failure, COPD or pneumonia): transitional care visit",
      specialty: "Primary Care",
      within_days: 7,
      severity: "HIGH",
    },
  },
  {
    use_type: "follow_up_rule",
    consumer: FOLLOW_UP,
    value_set_name: T2DM,
    config: {
      rule_key: "diabetes-follow-up",
      label: "type 2 diabetes: medication review and HbA1c",
      specialty: "Endocrinology",
      within_days: 14,
      severity: "MODERATE",
    },
  },
  {
    use_type: "follow_up_rule",
    consumer: FOLLOW_UP,
    value_set_name: STROKE,
    config: {
      rule_key: "stroke-neurology",
      label: "ischaemic stroke: stroke clinic review of secondary prevention",
      specialty: "Neurology",
      within_days: 14,
      severity: "HIGH",
    },
  },
  {
    use_type: "discharge_instruction",
    consumer: DISCHARGE_INSTRUCTIONS,
    value_set_name: ANTICOAGULANTS,
    config: {
      instruction_key: "anticoagulant-counselling",
      title: "Taking a blood thinner",
      text: "Take your blood thinner exactly as prescribed and do not stop it unless your doctor tells you to. Get care right away for black or bloody stools, blood in your urine, vomiting blood, a nosebleed that will not stop, or a bad fall or head injury. Do not take aspirin or NSAIDs such as ibuprofen unless your doctor approves. Tell every doctor and dentist that you take it. If you take warfarin, keep your INR blood test appointments and keep the vitamin K in your diet steady.",
      audience: "patient",
      order: 10,
    },
  },
  {
    use_type: "discharge_instruction",
    consumer: DISCHARGE_INSTRUCTIONS,
    value_set_name: HF,
    config: {
      instruction_key: "heart-failure-self-care",
      title: "Heart failure: daily self-care",
      text: "Weigh yourself every morning after using the bathroom and before breakfast, and write it down. Call your doctor if you gain more than 2 to 3 pounds in a day or 5 pounds in a week. Keep sodium under 2,000 mg a day and follow any fluid limit you were given. Take your heart medicines every day. Call your doctor for more swelling in your legs or belly, more shortness of breath, or needing more pillows to sleep. Call 911 for chest pain, severe breathlessness or fainting.",
      audience: "patient_and_caregiver",
      order: 20,
    },
  },
  {
    use_type: "discharge_instruction",
    consumer: DISCHARGE_INSTRUCTIONS,
    value_set_name: COPD,
    config: {
      instruction_key: "copd-self-care",
      title: "COPD: inhalers and breathing",
      text: "Use your inhalers exactly as prescribed; your inhaler technique was checked before discharge. Rinse your mouth after a steroid inhaler and carry your rescue inhaler at all times. Follow your COPD action plan: call your doctor if you need the rescue inhaler more often, your sputum changes colour, or you are more short of breath than usual. If you smoke, stopping is the most important thing you can do; ask about nicotine replacement and free quitline support (1-800-QUIT-NOW).",
      audience: "patient",
      order: 30,
    },
  },
  {
    use_type: "nursing_task",
    consumer: NURSING_TASKS,
    value_set_name: FALL_RISK,
    config: { ...FALL_TASK },
  },
  {
    use_type: "nursing_task",
    consumer: NURSING_TASKS,
    value_set_name: FALL,
    config: { ...FALL_TASK },
  },
  {
    use_type: "nursing_task",
    consumer: NURSING_TASKS,
    value_set_name: STROKE,
    config: {
      task_key: "aspiration-precautions",
      label: "Aspiration precautions",
      due_hint: "Swallow screen before any oral intake; HOB 30 degrees",
      order: 20,
    },
  },
  {
    use_type: "board_alert",
    consumer: BOARD_ALERT,
    value_set_name: SEPSIS,
    config: { pill_key: "sepsis-watch", label: "🚨 Sepsis Watch", severity: "critical", order: 10 },
  },
  {
    use_type: "board_alert",
    consumer: BOARD_ALERT,
    value_set_name: ACS,
    config: {
      pill_key: "cath-lab-alert",
      label: "❤️ Cath Lab Alert",
      severity: "critical",
      order: 20,
    },
  },
  {
    use_type: "board_alert",
    consumer: BOARD_ALERT,
    value_set_name: STROKE,
    config: { pill_key: "stroke-alert", label: "🧠 Stroke Alert", severity: "critical", order: 30 },
  },
];
