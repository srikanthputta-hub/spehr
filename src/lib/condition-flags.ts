/**
 * Chronic-condition flags on the patient chart, taken from published value sets: a patient whose coded conditions fall
 * inside the Hypertension set shows HTN, and so on. Nothing is hard-coded here but the label for each set; the codes
 * come from the value sets, so a re-published set changes the flags with no code change.
 *
 * Consumer: "Patient Condition Flags" (value_set_dependencies).
 */

import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { loadPublishedValueSetsForConsumer } from "@/lib/value-set-registry";

export const CONDITION_FLAG_CONSUMER = "Patient Condition Flags";

/** The published value set (by dependency name) and the short label shown on the chart. */
export const CONDITION_FLAGS: Array<{ valueSet: string; label: string; title: string }> = [
  { valueSet: "Hypertension", label: "HTN", title: "Hypertension" },
  { valueSet: "Type 2 diabetes mellitus", label: "T2DM", title: "Type 2 diabetes mellitus" },
  { valueSet: "COPD", label: "COPD", title: "Chronic obstructive pulmonary disease" },
  { valueSet: "Coronary arteriosclerosis", label: "CAD", title: "Coronary artery disease" },
  { valueSet: "Atrial Fibrillation", label: "AF", title: "Atrial fibrillation" },
  {
    valueSet: "Gastroesophageal reflux disease and descendants",
    label: "GERD",
    title: "Gastroesophageal reflux disease",
  },
  { valueSet: "SPEHR Hyperlipidemia", label: "HLD", title: "Hyperlipidemia" },
  { valueSet: "SPEHR Ischemic Stroke", label: "Stroke", title: "Ischemic stroke" },
];

export interface FlagSet {
  valueSet: string;
  codes: Set<string>;
}

export interface ConditionFlag {
  label: string;
  title: string;
  /** The patient's code that matched the value set. */
  matched: string;
}

/** Pure: which flags a patient's coded conditions earn, given the value sets' codes. */
export function conditionFlagsFor(
  patientCodes: Iterable<string>,
  sets: FlagSet[],
): ConditionFlag[] {
  const codes = [...patientCodes].map((c) => String(c).trim()).filter(Boolean);
  const out: ConditionFlag[] = [];
  for (const def of CONDITION_FLAGS) {
    const set = sets.find((s) => s.valueSet === def.valueSet);
    if (!set) continue;
    const matched = codes.find((c) => set.codes.has(c));
    if (matched) out.push({ label: def.label, title: def.title, matched });
  }
  return out;
}

let setsCache: { at: number; sets: FlagSet[] } | null = null;
const TTL_MS = 5 * 60_000;

export async function loadConditionFlagSets(): Promise<FlagSet[]> {
  if (setsCache && Date.now() - setsCache.at < TTL_MS) return setsCache.sets;
  const hits = await loadPublishedValueSetsForConsumer({ consumer: CONDITION_FLAG_CONSUMER });
  const sets: FlagSet[] = hits.map((h) => {
    const raw = Array.isArray(h.row?.codes) ? (h.row.codes as Array<Record<string, unknown>>) : [];
    const codes = new Set<string>();
    for (const c of raw) {
      const code = c && typeof c === "object" ? String(c.code ?? "").trim() : "";
      if (code) codes.add(code);
    }
    return { valueSet: h.value_set_name, codes };
  });
  setsCache = { at: Date.now(), sets };
  return sets;
}

/** The flags for a patient, from their recorded conditions and coded diagnoses. */
export function usePatientConditionFlags(mrn: string | null | undefined): ConditionFlag[] {
  const [flags, setFlags] = useState<ConditionFlag[]>([]);
  useEffect(() => {
    if (!mrn) return;
    let cancelled = false;
    (async () => {
      const [sets, conds, pat] = await Promise.all([
        loadConditionFlagSets(),
        supabase.from("conditions").select("snomed_code").eq("mrn", mrn),
        supabase.from("patients").select("snomed_codes").eq("mrn", mrn).maybeSingle(),
      ]);
      if (cancelled) return;
      const codes = new Set<string>();
      for (const c of (conds.data ?? []) as Array<{ snomed_code: string | null }>)
        if (c.snomed_code) codes.add(c.snomed_code);
      const arr = (pat.data as { snomed_codes?: string[] | null } | null)?.snomed_codes;
      for (const c of arr ?? []) codes.add(String(c));
      setFlags(conditionFlagsFor(codes, sets));
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mrn]);
  return flags;
}
