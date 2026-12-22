/**
 * The principal ICD-10-CM diagnosis an invoice is filed under (fhir_invoices.primary_diagnosis_icd10).
 *
 * In order: the documented working or discharge diagnosis; an active condition recorded for this encounter that names
 * a disease or injury; the symptom in the presenting complaint; a symptom recorded for this encounter; a chronic
 * condition, only when nothing else is known; and last R69. The complaint itself only ever gives a symptom code, so a
 * chart that says no more than "chest pain" is R07.9, not a myocardial infarction.
 *
 * `public.principal_diagnosis()` and its helpers (20261222190000_principal_diagnosis.sql) are the SQL copy;
 * principal-diagnosis.db.test.ts checks that both give the same answers.
 */

import { templateForDepartment } from "./auto-doc-catalog";
import { DEPARTMENTS } from "./chief-complaints";
import { CLINICAL_SCENARIOS, presentingComplaint } from "./clinical-scenarios";
import { toBillableIcd10 } from "./icd10-billable";
import { LOCAL_CROSSWALK } from "./local-crosswalk";

export interface CodedDiagnosis {
  code: string;
  display: string;
}

export type PrincipalSource =
  "diagnosis" | "condition" | "complaint" | "symptom" | "chronic" | "unspecified";

export interface PrincipalDiagnosis extends CodedDiagnosis {
  source: PrincipalSource;
}

export const UNSPECIFIED: PrincipalDiagnosis = {
  code: "R69",
  display: "Illness, unspecified",
  source: "unspecified",
};

/** ICD-10-CM titles of the scenario and department-template codes. */
const TITLES: Record<string, string> = {
  A09: "Infectious gastroenteritis and colitis, unspecified",
  "A41.9": "Sepsis, unspecified organism",
  "C34.90": "Malignant neoplasm of unspecified part of unspecified bronchus or lung",
  "C79.51": "Secondary malignant neoplasm of bone",
  "D70.1": "Agranulocytosis secondary to cancer chemotherapy",
  "E11.10": "Type 2 diabetes mellitus with ketoacidosis without coma",
  "E11.65": "Type 2 diabetes mellitus with hyperglycemia",
  "E86.0": "Dehydration",
  "F32.9": "Major depressive disorder, single episode, unspecified",
  "I16.0": "Hypertensive urgency",
  "I24.9": "Acute ischemic heart disease, unspecified",
  "I26.99": "Other pulmonary embolism without acute cor pulmonale",
  "I47.10": "Supraventricular tachycardia, unspecified",
  "I48.91": "Unspecified atrial fibrillation",
  "I50.9": "Heart failure, unspecified",
  "I63.9": "Cerebral infarction, unspecified",
  "I71.40": "Abdominal aortic aneurysm, without rupture, unspecified",
  "I82.409":
    "Acute embolism and thrombosis of unspecified deep veins of unspecified lower extremity",
  "J06.9": "Acute upper respiratory infection, unspecified",
  "J18.9": "Pneumonia, unspecified organism",
  "J44.1": "Chronic obstructive pulmonary disease with (acute) exacerbation",
  "J45.901": "Unspecified asthma with (acute) exacerbation",
  "J96.01": "Acute respiratory failure with hypoxia",
  "K35.80": "Unspecified acute appendicitis",
  "K40.90":
    "Unilateral inguinal hernia, without obstruction or gangrene, not specified as recurrent",
  "K81.0": "Acute cholecystitis",
  "K92.2": "Gastrointestinal hemorrhage, unspecified",
  "L98.9": "Disorder of the skin and subcutaneous tissue, unspecified",
  "M13.10": "Monoarthritis, not elsewhere classified, unspecified site",
  "M17.9": "Osteoarthritis of knee, unspecified",
  "M51.26": "Other intervertebral disc displacement, lumbar region",
  "M54.50": "Low back pain, unspecified",
  N10: "Acute pyelonephritis",
  "N63.0": "Unspecified lump in unspecified breast",
  "O46.90": "Antepartum hemorrhage, unspecified, unspecified trimester",
  "R22.1": "Localized swelling, mass and lump, neck",
  "R41.82": "Altered mental status, unspecified",
  "R50.9": "Fever, unspecified",
  R55: "Syncope and collapse",
  "S06.9X0A": "Unspecified intracranial injury without loss of consciousness, initial encounter",
  "S22.39XA": "Fracture of one rib, unspecified side, initial encounter for closed fracture",
  "S43.006A": "Unspecified dislocation of unspecified shoulder joint, initial encounter",
  "S52.501A":
    "Unspecified fracture of the lower end of right radius, initial encounter for closed fracture",
  "S63.509A": "Unspecified sprain of unspecified wrist, initial encounter",
  "S72.009A":
    "Fracture of unspecified part of neck of unspecified femur, initial encounter for closed fracture",
  "S82.001A": "Unspecified fracture of right patella, initial encounter for closed fracture",
  "S93.401A": "Sprain of unspecified ligament of right ankle, initial encounter",
  "T07.XXXA": "Unspecified multiple injuries, initial encounter",
  "T40.2X1A": "Poisoning by other opioids, accidental (unintentional), initial encounter",
  "T78.2XXA": "Anaphylactic shock, unspecified, initial encounter",
  "T81.49XA": "Infection following a procedure, other surgical site, initial encounter",
  "T84.53XA":
    "Infection and inflammatory reaction due to internal right knee prosthesis, initial encounter",
  "T84.84XA":
    "Pain due to internal orthopedic prosthetic devices, implants and grafts, initial encounter",
  "Z01.818": "Encounter for other preprocedural examination",
  "Z01.89": "Encounter for other specified special examinations",
  "Z03.89": "Encounter for observation for other suspected diseases and conditions ruled out",
};

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Never a principal diagnosis: R69 (the last resort), severe sepsis and septic shock (sequenced after the infection),
 * and external causes (V00–Y99), which only explain how an injury happened.
 */
const NOT_PRINCIPAL = /^(R69|R65|[V-Y])/;

/** Symptom, pain-only and unspecified-injury codes, which give way to anything more specific. */
const NONSPECIFIC = /^(R|M25\.5|M54|M79\.6|T14\.9|T78\.40)/;

/** The billable form of a code when it can be a principal diagnosis, otherwise null. */
function principalCode(code: string | null | undefined): string | null {
  const c = toBillableIcd10(code);
  return c && !NOT_PRINCIPAL.test(c) ? c : null;
}

/** Documented diagnosis name → code. Scenario names win over department templates, those over the crosswalk names. */
export const DIAGNOSIS_CODES: ReadonlyMap<string, CodedDiagnosis> = (() => {
  const map = new Map<string, CodedDiagnosis>();
  for (const [, name, code, display] of LOCAL_CROSSWALK) map.set(norm(name), { code, display });
  map.set("septic shock", { code: "A41.9", display: TITLES["A41.9"] });
  const add = (condition: string, code: string) => {
    if (principalCode(code)) map.set(norm(condition), { code, display: TITLES[code] ?? condition });
  };
  for (const d of DEPARTMENTS) {
    const t = templateForDepartment(d);
    add(t.condition, t.icd10Seed);
  }
  for (const s of CLINICAL_SCENARIOS) add(s.condition, s.icd10);
  return map;
})();

/** Complaint wording → symptom code. The first matching pattern wins, so order matters. */
export const COMPLAINT_SYMPTOMS: ReadonlyArray<CodedDiagnosis & { pattern: RegExp }> = (
  [
    [/\bfaint|syncop|passed out|black(ed|ing) out/, "R55", "Syncope and collapse"],
    [/unresponsive|altered mental/, "R41.82", "Altered mental status, unspecified"],
    [/drows|somnolen/, "R40.0", "Somnolence"],
    [/slurred speech/, "R47.81", "Slurred speech"],
    [/facial (droop|weakness)/, "R29.810", "Facial weakness"],
    [/cough(ing|ed)? up blood|hemoptysis/, "R04.2", "Hemoptysis"],
    [/pain when breathing|pleuritic/, "R07.1", "Chest pain on breathing"],
    [/chest (pain|pressure|tightness|discomfort)|angina/, "R07.9", "Chest pain, unspecified"],
    [/oxygen levels? drop|hypox/, "R09.02", "Hypoxemia"],
    [/short(ness)? of breath|gasping/, "R06.02", "Shortness of breath"],
    [/wheez/, "R06.2", "Wheezing"],
    [
      /dyspnea|breathless|trouble breathing|difficulty breathing|asthma attack/,
      "R06.00",
      "Dyspnea, unspecified",
    ],
    [/rectal bleeding/, "K62.5", "Hemorrhage of anus and rectum"],
    [/vomiting blood|hematemesis/, "K92.0", "Hematemesis"],
    [/(abdominal|abdomen|belly|stomach) pain|gallbladder/, "R10.9", "Unspecified abdominal pain"],
    [/\bgroin\b/, "R10.30", "Lower abdominal pain, unspecified"],
    [/burning with urination|painful urination|dysuria/, "R30.0", "Dysuria"],
    [/flank pain/, "R10.9", "Unspecified abdominal pain"],
    [/fever|febrile|high temperature|pyrexia/, "R50.9", "Fever, unspecified"],
    [/low blood pressure|hypotensi/, "I95.9", "Hypotension, unspecified"],
    [/high blood sugar|hyperglyc/, "R73.9", "Hyperglycemia, unspecified"],
    [/nausea.*vomit|vomit.*nausea/, "R11.2", "Nausea with vomiting, unspecified"],
    [/vomit/, "R11.10", "Vomiting, unspecified"],
    [/nausea/, "R11.0", "Nausea"],
    [/diarrhea/, "R19.7", "Diarrhea, unspecified"],
    [/\bhives\b|urticaria/, "L50.9", "Urticaria, unspecified"],
    [/allergic reaction/, "T78.40XA", "Allergy, unspecified, initial encounter"],
    [/palpitation|racing heart|heart pounding/, "R00.2", "Palpitations"],
    [/irregular heartbeat|heart rate fluctuat/, "R00.9", "Unspecified abnormalities of heart beat"],
    [/back pain|slipped disc|lumbar/, "M54.50", "Low back pain, unspecified"],
    [
      /(broke|sprain|fractur|injur|twist).*\bwrist|\bwrist (fractur|injur|sprain)/,
      "S69.90XA",
      "Unspecified injury of unspecified wrist, hand and finger(s), initial encounter",
    ],
    [
      /\bhip (fractur|injur)|(broke|injur).*\bhip\b/,
      "S79.919A",
      "Unspecified injury of unspecified hip, initial encounter",
    ],
    [
      /shoulder (dislocat|injur|fractur)|(dislocat|injur|broke).*\bshoulder/,
      "S49.90XA",
      "Unspecified injury of shoulder and upper arm, unspecified arm, initial encounter",
    ],
    [
      /(twist|sprain|broke|injur).*\bankle|\bankle (fractur|injur|sprain)/,
      "S99.919A",
      "Unspecified injury of unspecified ankle, initial encounter",
    ],
    [
      /broken ribs?|\brib (fractur|injur)/,
      "S29.9XXA",
      "Unspecified injury of thorax, initial encounter",
    ],
    [/knee pain/, "M25.569", "Pain in unspecified knee"],
    [/joint pain|painful.*joint/, "M25.50", "Pain in unspecified joint"],
    [/bone pain/, "M89.8X9", "Other specified disorders of bone, unspecified site"],
    [/(lump|mass).*\bbreast|breast (lump|mass)/, "N63.0", "Unspecified lump in unspecified breast"],
    [/(lump|mass).*\bneck|neck (lump|mass)/, "R22.1", "Localized swelling, mass and lump, neck"],
    [/mouth sores?/, "K13.79", "Other lesions of oral mucosa"],
    [/redness/, "L53.9", "Erythematous condition, unspecified"],
    [/dehydrat/, "E86.0", "Dehydration"],
    [/headache|migraine/, "R51.9", "Headache, unspecified"],
    [/weakness/, "R53.1", "Weakness"],
    [/confus/, "R41.0", "Disorientation, unspecified"],
    [/dizz|lightheaded/, "R42", "Dizziness and giddiness"],
    [/leg swelling|swollen legs?/, "R60.0", "Localized edema"],
    [/cough/, "R05.9", "Cough, unspecified"],
    [
      /\bfell\b|\bfall\b|injur|trauma|laceration|accident|fractur/,
      "T14.90XA",
      "Injury, unspecified, initial encounter",
    ],
    [/fatigue|tired|exhaust/, "R53.83", "Other fatigue"],
    [/chills/, "R68.83", "Chills (without fever)"],
    [/\bpain/, "R52", "Pain, unspecified"],
  ] as Array<[RegExp, string, string]>
).map(([pattern, code, display]) => ({ pattern, code, display }));

/** The symptom code for a presenting complaint, or null when the wording names no known symptom. */
export function symptomForComplaint(complaint: string | null | undefined): CodedDiagnosis | null {
  const text = norm(presentingComplaint(complaint));
  const hit = COMPLAINT_SYMPTOMS.find((s) => s.pattern.test(text));
  return hit ? { code: hit.code, display: hit.display } : null;
}

export interface PrincipalPatient {
  diagnosis?: string | null;
  chief_complaint?: string | null;
  icd10_codes?: string[] | null;
}

export interface PrincipalCondition {
  icd10_code: string | null;
  icd10_display?: string | null;
  category?: string | null;
  clinical_status?: string | null;
}

const titleOf = (code: string, fallback: string | null | undefined) =>
  TITLES[code] ??
  LOCAL_CROSSWALK.find((r) => r[2] === code)?.[3] ??
  COMPLAINT_SYMPTOMS.find((s) => s.code === code)?.display ??
  (fallback?.trim() || code);

/** The principal diagnosis for a chart. `conditions` are in chart order: onset, then time recorded. */
export function principalDiagnosis(
  p: PrincipalPatient,
  conditions: PrincipalCondition[],
): PrincipalDiagnosis {
  const named = DIAGNOSIS_CODES.get(norm(p.diagnosis));
  if (named) return { ...named, source: "diagnosis" };
  // Auto Doc writes the working diagnosis' own code first; the codes after it are UMLS relatives.
  const coded = principalCode(p.icd10_codes?.[0]);
  if (coded) return { code: coded, display: titleOf(coded, p.diagnosis), source: "diagnosis" };

  const active = conditions.flatMap((c) => {
    const code = principalCode(c.icd10_code);
    if (!code || norm(c.clinical_status || "active") !== "active") return [];
    return [
      {
        code,
        display: titleOf(code, c.icd10_display),
        encounter: norm(c.category) === "encounter-diagnosis",
      },
    ];
  });
  const pick = (source: PrincipalSource, test: (c: (typeof active)[number]) => boolean) => {
    const hit = active.find(test);
    return hit ? { code: hit.code, display: hit.display, source } : null;
  };

  const symptom = symptomForComplaint(p.chief_complaint);
  return (
    pick("condition", (c) => c.encounter && !NONSPECIFIC.test(c.code)) ??
    (symptom ? { ...symptom, source: "complaint" as const } : null) ??
    pick("symptom", (c) => c.encounter) ??
    pick("chronic", () => true) ??
    UNSPECIFIED
  );
}
