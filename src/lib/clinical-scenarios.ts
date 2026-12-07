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

/** The scenario for a presenting complaint, or null when none is defined (the department template applies). */
export function scenarioForComplaint(
  complaint: string | null | undefined,
): ClinicalScenario | null {
  return BY_COMPLAINT.get(norm(complaint)) ?? null;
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
