/**
 * Diagnosis-specific clinical scenarios for the auto-generated admissions.
 *
 * Every presenting complaint maps to one scenario (a diagnosis profile) that drives the notes, the medication
 * and laboratory orders, the laboratory results and the imaging studies, so a patient with a pulmonary embolus
 * is worked up like one rather than like "Pulmonology in general". A complaint with no scenario falls back to the
 * department template, so nothing that worked before stops working.
 *
 * The data lives in src/data/clinical-scenarios.json. Pure: no I/O, so the browser cascade and the server
 * pipeline build identical templates.
 */

import data from "@/data/clinical-scenarios.json";
import type {
  ConditionTemplate,
  ImagingOutcome,
  ImagingTemplate,
  LabTemplate,
  MedTemplate,
} from "./auto-doc-catalog";

interface ScenarioLab {
  loinc: string;
  name: string;
  unit: string;
  ref: string;
  lo: number;
  hi: number;
  decimals: number;
  abnormalChance: number;
  abnormal: [number, number];
  criticalLow?: number;
  criticalHigh?: number;
}

interface ScenarioImaging {
  exam: string;
  outcomes: ImagingOutcome[];
}

export interface DifferentialItem {
  dx: string;
  likelihood: string;
  rationale: string;
}

/** What the chart shows for the patient's care: typical vital signs, differential, goals, diet and precautions. */
export interface CareProfile {
  vitals: { hr: number; sys: number; dia: number; spo2: number; rr: number; tempF: number };
  differential: DifferentialItem[];
  goals: string[];
  nursing: string[];
  diet: string;
  activity: string;
  precautions: string;
  healthMaintenance: string[];
  consults?: string[];
  /** Level of consciousness and mobility, where the diagnosis determines them. */
  loc?: string;
  mobility?: string;
  /** No maintenance fluids (for example volume overload): the IV line is saline-locked. */
  ivLock?: boolean;
}

export interface ClinicalScenario {
  key: string;
  condition: string;
  snomed: string;
  icd10: string;
  complaints: string[];
  hpi: string;
  assessment: string;
  plan: string;
  discharge: string;
  meds: MedTemplate[];
  labs: ScenarioLab[];
  imaging: ScenarioImaging[];
  care: CareProfile;
}

export const CLINICAL_SCENARIOS = data.scenarios as unknown as ClinicalScenario[];
export const SCENARIO_EXAMS = data.exams as Record<string, { snomed: string; display: string }>;

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const BY_COMPLAINT = new Map<string, ClinicalScenario>();
for (const s of CLINICAL_SCENARIOS) for (const c of s.complaints) BY_COMPLAINT.set(norm(c), s);

const uniform = (a: number, b: number) => a + Math.random() * (b - a);
const round = (v: number, d: number) => {
  const m = Math.pow(10, d);
  return Math.round(v * m) / m;
};

/** A result drawn from the scenario's profile: abnormal with the stated chance, flagged against the reference range. */
export function labFromScenario(l: ScenarioLab): LabTemplate {
  return {
    loinc: l.loinc,
    name: l.name,
    unit: l.unit,
    ref: l.ref,
    gen: () => {
      const abnormal = Math.random() < l.abnormalChance;
      const span = l.hi - l.lo;
      const v = round(
        abnormal
          ? uniform(l.abnormal[0], l.abnormal[1])
          : uniform(l.lo + span * 0.1, l.hi - span * 0.1),
        l.decimals,
      );
      let flag: "L" | "H" | "N" | "C" = v < l.lo ? "L" : v > l.hi ? "H" : "N";
      if (l.criticalHigh != null && v >= l.criticalHigh) flag = "C";
      if (l.criticalLow != null && v <= l.criticalLow) flag = "C";
      return { value: v, flag };
    },
  };
}

function imagingFromScenario(s: ClinicalScenario): ImagingTemplate[] {
  return s.imaging.map((i) => {
    const exam = SCENARIO_EXAMS[i.exam];
    return {
      examType: i.exam,
      snomed: exam.snomed,
      snomedDisplay: exam.display,
      outcomes: i.outcomes,
    };
  });
}

const cache = new Map<string, ConditionTemplate>();

function build(s: ClinicalScenario): ConditionTemplate {
  const hit = cache.get(s.key);
  if (hit) return hit;
  const tpl: ConditionTemplate = {
    condition: s.condition,
    icd10Seed: s.icd10,
    snomedSeed: s.snomed,
    hpi: s.hpi,
    assessment: s.assessment,
    plan: s.plan,
    discharge: s.discharge,
    meds: s.meds,
    labs: s.labs.map(labFromScenario),
    imaging: imagingFromScenario(s),
  };
  cache.set(s.key, tpl);
  return tpl;
}

const FOLLOW_UP_PREFIX =
  /^\s*(?:post-discharge (?:follow-up for|[^:]*follow-up within [0-9]+ days:)\s+(?!recent admission))+/i;

/** The complaint itself: recall admissions used to be stored as "Post-discharge follow-up for <complaint>".
 * `public.presenting_complaint()` is the SQL copy. */
export function presentingComplaint(complaint: string | null | undefined): string {
  return (complaint ?? "").replace(FOLLOW_UP_PREFIX, "").trim();
}

/** The scenario for a presenting complaint, or null when none is defined (the department template applies). */
export function scenarioForComplaint(
  complaint: string | null | undefined,
): ClinicalScenario | null {
  return BY_COMPLAINT.get(norm(presentingComplaint(complaint))) ?? null;
}

/** The condition template for a presenting complaint, or null when none is defined. */
export function templateForComplaint(
  complaint: string | null | undefined,
): ConditionTemplate | null {
  const s = scenarioForComplaint(complaint);
  return s ? build(s) : null;
}

/** Scenario lab templates by name, for result generation by test name. */
export function scenarioLabTemplates(): LabTemplate[] {
  return CLINICAL_SCENARIOS.flatMap((s) => build(s).labs);
}

const BY_KEY = new Map(CLINICAL_SCENARIOS.map((s) => [s.key, s]));
const BY_CONDITION = new Map(CLINICAL_SCENARIOS.map((s) => [norm(s.condition), s]));

/** Free-text diagnoses and complaints from manual admissions, most specific first. */
const KEYWORDS: Array<[RegExp, string]> = [
  [/\bstroke\b|\bcva\b|cerebral infarct|facial droop|slurred speech|one-?sided weakness/, "stroke"],
  [/anaphyla/, "anaphylaxis"],
  [/neutropeni/, "febrile_neutropenia"],
  [/\bsepsis\b|\bseptic\b(?! arthritis)/, "sepsis"],
  [/\bdka\b|ketoacidosis|hyperglyc|hyperosmolar/, "hyperglycemia"],
  [/pulmonary embol/, "pe"],
  [/deep vein thromb|\bdvt\b/, "dvt"],
  [/\bn?stemi\b|myocardial infarct|acute coronary|\bacs\b|unstable angina|chest pain/, "acs"],
  [/heart failure|\bchf\b|pulmonary edema/, "hf_exac"],
  [/atrial fib/, "afib_rvr"],
  [/respiratory failure/, "resp_failure"],
  [/pneumonia/, "pneumonia"],
  [/\bcopd\b/, "copd_exac"],
  [/asthma/, "asthma"],
  [/appendicitis/, "appendicitis"],
  [/cholecystitis/, "cholecystitis"],
  [/pyelonephritis/, "pyelo"],
  [/gastroenteritis/, "gastroenteritis"],
  [/lower (?:gi|gastrointestinal) bleed|rectal bleeding/, "lgi_bleed"],
  [/opioid overdose/, "opioid_od"],
  [/hip fracture/, "hip_fx"],
  [/syncope/, "syncope"],
];

const scenarioByKeyword = (text: string): ClinicalScenario | null => {
  const t = text.toLowerCase();
  const hit = KEYWORDS.find(([re]) => re.test(t));
  return hit ? (BY_KEY.get(hit[1]) ?? null) : null;
};

/** The parts of a patient record that decide the scenario. */
export interface Presentation {
  chief_complaint?: string | null;
  diagnosis?: string | null;
}

/** The scenario a patient's chart follows: exact complaint, then coded diagnosis, then keywords; null when unknown. */
export function scenarioForPatient(p: Presentation): ClinicalScenario | null {
  return (
    scenarioForComplaint(p.chief_complaint) ??
    BY_CONDITION.get(norm(p.diagnosis)) ??
    scenarioByKeyword(p.diagnosis ?? "") ??
    scenarioByKeyword(presentingComplaint(p.chief_complaint))
  );
}

/** Used when no scenario matches: true for any inpatient, and names no diagnosis. */
export const GENERIC_CARE: CareProfile = {
  vitals: { hr: 76, sys: 118, dia: 71, spo2: 98, rr: 16, tempF: 98.4 },
  differential: [],
  goals: [
    "Vital signs within the ordered parameters",
    "Pain at or below the patient's stated goal",
    "Working diagnosis confirmed and plan reviewed with the patient",
  ],
  nursing: ["Vital signs and focused assessment every 4 hours", "Fall-risk screen each shift"],
  diet: "Per provider order; confirm before serving",
  activity: "Per provider order; assist until assessed",
  precautions: "Standard + Fall",
  healthMaintenance: ["Review vaccination and age-appropriate screening before discharge"],
};

export function careProfileFor(p: Presentation): CareProfile {
  return scenarioForPatient(p)?.care ?? GENERIC_CARE;
}

/** True when nothing may be given by mouth yet. */
export const isNilByMouth = (care: CareProfile) => /^nil by mouth/i.test(care.diet);

/** Consult-note text for the presentation. Without a matching scenario it names no diagnosis at all. */
export function differentialNote(p: Presentation): string {
  const s = scenarioForPatient(p);
  if (!s) {
    const cc = presentingComplaint(p.chief_complaint);
    return `Decision support: no differential is on file for ${cc ? `"${cc}"` : "this presentation"}. Complete the history, examination and initial results before narrowing the diagnosis.`;
  }
  const [first, ...rest] = s.care.differential;
  return [
    `Decision support for ${s.condition}: consider ${first.dx} first (${first.rationale.replace(/\.$/, "").replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}).`,
    `Also consider ${rest.map((d) => d.dx).join("; ")}.`,
    `Suggested plan: ${s.plan}`,
  ].join(" ");
}
