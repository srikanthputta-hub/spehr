/**
 * The problem list: the working diagnosis, then the patient's active coded conditions, then any history the coding
 * pipeline has not turned into a condition yet. Single words picked out of the presenting complaint ("dull pain",
 * "fall") are symptoms of this visit, not problems, and are left out when a working diagnosis exists.
 */
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { presentingComplaint, scenarioForPatient, type Presentation } from "./clinical-scenarios";
import { toBillableIcd10 } from "./icd10-billable";

export interface ConditionRow {
  display_text: string | null;
  category: string | null;
  clinical_status: string | null;
  snomed_code: string | null;
  snomed_display: string | null;
  icd10_code: string | null;
  source_section: string | null;
  onset_date?: string | null;
}

export interface Problem {
  name: string;
  /** "Working diagnosis" for this admission, or "Chronic". */
  kind: "Working diagnosis" | "Chronic";
  icd10: string | null;
  snomed: string | null;
}

export interface ProblemPatient extends Presentation {
  past_medical_history?: string | null;
  snomed_codes?: string[] | null;
  icd10_codes?: string[] | null;
}

const ALIAS: Record<string, string> = {
  htn: "hypertension",
  "essential hypertension": "hypertension",
  "type 2 diabetes mellitus": "type 2 diabetes",
  gerd: "gastroesophageal reflux disease",
  copd: "chronic obstructive pulmonary disease",
  "coronary arteriosclerosis": "coronary artery disease",
};
const keyOf = (name: string) => {
  const k = name.trim().toLowerCase().replace(/\s+/g, " ");
  return ALIAS[k] ?? k;
};

const ACTIVE = /^(active|recurrence|relapse)$/i;
const CHRONIC = /^(problem-list-item|medical-history)$/i;

export function buildProblemList(p: ProblemPatient, conditions: ConditionRow[]): Problem[] {
  const out: Problem[] = [];
  const names = new Set<string>();
  const codes = new Set<string>();
  const add = (x: Problem) => {
    const k = keyOf(x.name);
    if (!x.name.trim() || names.has(k) || (x.snomed && codes.has(x.snomed))) return;
    names.add(k);
    if (x.snomed) codes.add(x.snomed);
    out.push(x);
  };

  const scenario = scenarioForPatient(p);
  const complaint = presentingComplaint(p.chief_complaint);
  // The diagnosis as it was recorded. The scenario is a keyword match, and may only name what nobody has diagnosed yet
  // or code the very diagnosis that is recorded: a neighbouring condition must not replace it.
  const recorded = p.diagnosis?.trim();
  const same = scenario && (!recorded || keyOf(recorded) === keyOf(scenario.condition));
  const working = recorded || scenario?.condition || complaint;
  if (working)
    add({
      name: working,
      kind: "Working diagnosis",
      icd10: (same ? scenario.icd10 : toBillableIcd10(p.icd10_codes?.[0])) ?? null,
      snomed: (same ? scenario.snomed : p.snomed_codes?.[0]) ?? null,
    });

  for (const c of conditions) {
    if (c.clinical_status && !ACTIVE.test(c.clinical_status)) continue;
    if (!CHRONIC.test(c.category ?? "") && c.source_section !== "pmh") continue;
    add({
      name: (c.display_text ?? c.snomed_display ?? "").trim(),
      kind: "Chronic",
      icd10: toBillableIcd10(c.icd10_code),
      snomed: c.snomed_code,
    });
  }
  for (const h of (p.past_medical_history ?? "").split(/[;,\n]/)) {
    const name = h.trim();
    if (name && !/^(none|no significant|n\/a|unknown)/i.test(name))
      add({ name, kind: "Chronic", icd10: null, snomed: null });
  }
  return out;
}

/** The patient's problem list. The working diagnosis and history show at once; coded conditions join when loaded. */
export function useProblemList(p: ProblemPatient & { mrn: string }): Problem[] {
  const [rows, setRows] = useState<ConditionRow[]>([]);
  useEffect(() => {
    let cancelled = false;
    setRows([]);
    void supabase
      .from("conditions")
      .select(
        "display_text, category, clinical_status, snomed_code, snomed_display, icd10_code, source_section, onset_date",
      )
      .eq("mrn", p.mrn)
      .order("created_at", { ascending: true })
      .then(({ data }) => {
        if (!cancelled) setRows((data ?? []) as ConditionRow[]);
      });
    return () => {
      cancelled = true;
    };
  }, [p.mrn]);
  return buildProblemList(p, rows);
}
