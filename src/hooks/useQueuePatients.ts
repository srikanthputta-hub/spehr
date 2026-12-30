import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { ChartedAllergy } from "@/lib/allergies";

export interface QueuePatient {
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  age: number | null;
  gender: string | null;
  room: string | null;
  allergies: string | null;
  environmental_allergies: string | null;
}

export interface QueuePatients {
  patients: Map<string, QueuePatient>;
  /** Null when the charted allergies could not be read. */
  charted: (ChartedAllergy & { mrn: string | null })[] | null;
}

/**
 * The names, beds and allergies behind the orders of a department's queue. Null until they have been read, and it stays
 * null when they could not be: the queue then shows what the order itself says.
 */
export function useQueuePatients(mrns: string[]): QueuePatients | null {
  const [read, setRead] = useState<QueuePatients | null>(null);
  const key = [...new Set(mrns)].sort().join(",");
  useEffect(() => {
    if (!key) return;
    let current = true;
    const list = key.split(",");
    void Promise.all([
      supabase
        .from("patients")
        .select("mrn, first_name, last_name, age, gender, room, allergies, environmental_allergies")
        .in("mrn", list),
      supabase
        .from("allergies")
        .select("mrn, substance, reaction")
        .eq("status", "active")
        .in("mrn", list),
    ]).then(([p, a]) => {
      if (current && !p.error)
        setRead({
          patients: new Map((p.data ?? []).map((r) => [r.mrn, r])),
          charted: a.error ? null : a.data,
        });
    });
    return () => {
      current = false;
    };
  }, [key]);
  return read;
}
