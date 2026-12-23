import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { PATIENT_HIT_COLUMNS, patientQueries, type PatientHit } from "./palette-search";

const DEBOUNCE_MS = 250;
/** Rows read per query. Two queries at most run for each search. */
const FETCH_LIMIT = 25;

export interface PatientSearch {
  /** `idle`: too little typed to search for. */
  state: "idle" | "searching" | "done" | "error";
  hits: PatientHit[];
}

async function read(filters: string[]): Promise<PatientHit[]> {
  if (filters.length === 0) return [];
  let q = supabase.from("patients").select(PATIENT_HIT_COLUMNS);
  for (const f of filters) q = q.or(f);
  const { data, error } = await q
    // "Admitted" sorts before "Discharged".
    .order("status", { ascending: true })
    .order("admission_time", { ascending: false, nullsFirst: false })
    .limit(FETCH_LIMIT);
  if (error) throw error;
  return data ?? [];
}

/** Patients across the network for what is typed. Results are only ever those of the current text. */
export function usePatientSearch(query: string): PatientSearch {
  const [result, setResult] = useState<{ query: string; failed: boolean; hits: PatientHit[] }>();
  const searchable = patientQueries(query) !== null;

  useEffect(() => {
    const queries = patientQueries(query);
    if (!queries) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const [a, b] = await Promise.all([read(queries.identity), read(queries.clinical)]);
        if (!cancelled) setResult({ query, failed: false, hits: [...a, ...b] });
      } catch {
        if (!cancelled) setResult({ query, failed: true, hits: [] });
      }
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  if (!searchable) return { state: "idle", hits: [] };
  if (result?.query !== query) return { state: "searching", hits: [] };
  return { state: result.failed ? "error" : "done", hits: result.hits };
}
