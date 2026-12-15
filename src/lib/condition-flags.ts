/**
 * Chronic-condition flags on the patient chart, taken from published value sets: a patient whose coded conditions fall
 * inside the Hypertension set shows HTN, and so on. The codes come from the value sets and the chips themselves (which
 * set, label, title, order) from `value_set_uses` rows of use_type "chart_chip", so a newly bound set with a chip row
 * shows a new chip with no code change. `CONDITION_FLAGS` below is only the fallback when that table cannot answer.
 *
 * Consumer: "Patient Condition Flags" (value_set_dependencies + value_set_uses).
 */

import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { loadPublishedValueSetsForConsumer } from "@/lib/value-set-registry";
import { sortChips, usesFor, type ValueSetUseOf } from "@/lib/value-set-uses";

export const CONDITION_FLAG_CONSUMER = "Patient Condition Flags";

/** Built-in chips (the fallback): the published value set (by dependency name) and the short label shown on the chart. */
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

export type ChipDef = { valueSet: string; label: string; title: string };

/** The built-in chips as chart_chip uses (what the seed migration inserts). */
export const DEFAULT_CHART_CHIP_USES: ValueSetUseOf<"chart_chip">[] = CONDITION_FLAGS.map(
  (f, i) => ({
    consumer: CONDITION_FLAG_CONSUMER,
    value_set_name: f.valueSet,
    use_type: "chart_chip",
    enabled: true,
    config: { label: f.label, title: f.title, order: (i + 1) * 10 },
  }),
);

/** chart_chip uses, in display order, as chip definitions. */
export function chipDefsFromUses(uses: ValueSetUseOf<"chart_chip">[]): ChipDef[] {
  return sortChips(uses).map((u) => ({
    valueSet: u.value_set_name,
    label: u.config.label,
    title: u.config.title,
  }));
}

/** The chips to show: from value_set_uses, or the built-in list when it cannot answer. Never throws. */
export async function loadChipDefs(): Promise<ChipDef[]> {
  return chipDefsFromUses(
    await usesFor("chart_chip", CONDITION_FLAG_CONSUMER, DEFAULT_CHART_CHIP_USES),
  );
}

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
  chips: ChipDef[] = CONDITION_FLAGS,
): ConditionFlag[] {
  const codes = [...patientCodes].map((c) => String(c).trim()).filter(Boolean);
  const out: ConditionFlag[] = [];
  for (const def of chips) {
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
      const [sets, chips, conds, pat] = await Promise.all([
        loadConditionFlagSets(),
        loadChipDefs(),
        supabase.from("conditions").select("snomed_code").eq("mrn", mrn),
        supabase.from("patients").select("snomed_codes").eq("mrn", mrn).maybeSingle(),
      ]);
      if (cancelled) return;
      const codes = new Set<string>();
      for (const c of (conds.data ?? []) as Array<{ snomed_code: string | null }>)
        if (c.snomed_code) codes.add(c.snomed_code);
      const arr = (pat.data as { snomed_codes?: string[] | null } | null)?.snomed_codes;
      for (const c of arr ?? []) codes.add(String(c));
      setFlags(conditionFlagsFor(codes, sets, chips));
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mrn]);
  return flags;
}
