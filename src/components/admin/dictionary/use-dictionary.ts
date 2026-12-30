import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { entriesNamed, type DictEntry } from "./code-systems";

/** How many of the latest admissions count as "recent" when codes in use are marked. */
const RECENT_ADMISSIONS = 15;

/** Every entry of the dictionary; null until it has been read. A slow or failed read is an error, not an empty list. */
export function useDictionary() {
  const [rows, setRows] = useState<DictEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await fetchWithTimeout<{
      data: DictEntry[] | null;
      error: { message: string } | null;
    }>(
      async () =>
        await supabase
          .from("medical_terminology")
          .select("id, code_system, code, display, category, description, status")
          .order("code_system")
          .order("code"),
      { data: null, error: DATABASE_TIMEOUT },
      15_000,
    );
    setError(error?.message ?? null);
    if (!error) setRows(data ?? []);
  }, []);

  useEffect(() => void load(), [load]);
  return { rows, setRows, error, load };
}

export interface RecentCodes {
  /** How many admissions were looked at. */
  admissions: number;
  bySystem: Record<string, Set<string>>;
}

/** The codes the latest admissions use, by code system: coded on the patient, or matched by name. */
export function useRecentCodes(facility: string, rows: DictEntry[] | null) {
  const [recent, setRecent] = useState<RecentCodes | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!rows) return;
    let current = true;
    (async () => {
      const q = supabase
        .from("patients")
        .select("mrn, chief_complaint, diagnosis, icd10_codes, snomed_codes")
        .order("admission_time", { ascending: false })
        .limit(RECENT_ADMISSIONS);
      const patients = await (facility === "all" ? q : q.eq("facility_name", facility));
      if (patients.error) throw patients.error;
      const mrns = patients.data.map((p) => p.mrn).filter(Boolean);
      const [labs, meds] = await Promise.all([
        supabase.from("lab_orders").select("test_type").in("patient_mrn", mrns),
        supabase
          .from("medication_orders")
          .select("medication_name, drug_name")
          .in("patient_mrn", mrns),
      ]);
      if (labs.error ?? meds.error) throw labs.error ?? meds.error;
      const reasons = patients.data.flatMap((p) => [p.chief_complaint, p.diagnosis]);
      const matched = (system: string, names: (string | null)[], coded: string[] = []) =>
        new Set([
          ...coded,
          ...entriesNamed(
            rows.filter((r) => r.code_system === system),
            [...new Set(names)].filter((n): n is string => !!n),
          ).map((r) => r.code),
        ]);
      if (!current) return;
      setFailed(false);
      setRecent({
        admissions: patients.data.length,
        bySystem: {
          "ICD-10": matched(
            "ICD-10",
            reasons,
            patients.data.flatMap((p) => p.icd10_codes ?? []),
          ),
          "SNOMED CT": matched(
            "SNOMED CT",
            reasons,
            patients.data.flatMap((p) => p.snomed_codes ?? []),
          ),
          LOINC: matched(
            "LOINC",
            labs.data!.map((l) => l.test_type),
          ),
          RxNorm: matched(
            "RxNorm",
            meds.data!.map((m) => m.medication_name || m.drug_name),
          ),
          VSAC: new Set(rows.filter((r) => r.code_system === "VSAC").map((r) => r.code)),
        },
      });
    })().catch(() => {
      if (current) setFailed(true);
    });
    return () => {
      current = false;
    };
  }, [facility, rows, attempt]);

  return { recent, failed, retry: () => setAttempt((n) => n + 1) };
}

/** Where a code system's codes are kept on patient records. VSAC entries are not on any record. */
const RECORDS = {
  "ICD-10": ["conditions", "icd10_code"],
  "SNOMED CT": ["conditions", "snomed_code"],
  LOINC: ["lab_orders", "loinc_code"],
  RxNorm: ["medication_orders", "rxnorm_code"],
} as const;

/** How many patient records use this entry's code; null when that could not be read. */
export async function countRecordsUsing(entry: DictEntry): Promise<number | null> {
  const where = (RECORDS as Record<string, readonly [string, string] | undefined>)[
    entry.code_system
  ];
  if (!where) return 0;
  try {
    const { count, error } = await supabase
      .from(where[0] as "conditions")
      .select("id", { count: "exact", head: true })
      .eq(where[1] as "icd10_code", entry.code);
    return error ? null : count;
  } catch {
    return null;
  }
}
