import { useCallback, useEffect, useRef, useState } from "react";
import { loadPrecautions } from "@/components/admissions/useBedBoard";
import { useVisibilityRefetch } from "@/hooks/useVisibilityRefetch";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { LAB_STATUSES, MED_STATUSES, RAD_STATUSES } from "@/lib/order-status";
import { windowStart } from "@/lib/shift-staffing";

const PATIENT_COLUMNS =
  "mrn, status, assigned_department, admission_time, discharge_time, target_discharge_at, snomed_codes";

export interface HouseRecord {
  mrn: string | null;
  status: string | null;
  assigned_department: string | null;
  admission_time: string | null;
  discharge_time: string | null;
  target_discharge_at: string | null;
  snomed_codes: string[] | null;
}

type Reply<T> = { data: T | null; error: { message: string } | null };

/**
 * Everyone admitted now, and every stay that began or ended inside the counting window. Older discharged rows are left
 * out: they are not counted, and with them the inpatients would not fit into one page of 1000 rows.
 */
async function loadPatients(facility: string): Promise<Reply<HouseRecord[]>> {
  const from = windowStart(Date.now());
  return fetchWithTimeout<Reply<HouseRecord[]>>(
    async () => {
      const recent = supabase
        .from("patients")
        .select(PATIENT_COLUMNS)
        .or(`status.eq.Admitted,admission_time.gte."${from}",discharge_time.gte."${from}"`)
        .order("admission_time", { ascending: false });
      // Records without a facility belong to Memorial Hospital.
      const { data, error } = await (facility === "Memorial Hospital"
        ? recent.or(`facility_name.eq."${facility}",facility_name.is.null`)
        : recent.eq("facility_name", facility));
      return { data, error };
    },
    { data: null, error: DATABASE_TIMEOUT },
  );
}

export interface Backlog {
  id: "verify" | "collect" | "process" | "read";
  /** Null when it could not be read. */
  waiting: number | null;
  oldest: string | null;
}

/** How many orders wait at each department and since when, by the same status lists as its queue. */
async function loadBacklogs(facility: string): Promise<Backlog[]> {
  type Counted = Reply<{ since: string | null }[]> & { count: number | null };
  const read = async (id: Backlog["id"], query: () => Promise<Counted>): Promise<Backlog> => {
    const { data, count, error } = await fetchWithTimeout<Counted>(query, {
      data: null,
      count: null,
      error: DATABASE_TIMEOUT,
    });
    return error || count === null
      ? { id, waiting: null, oldest: null }
      : { id, waiting: count, oldest: data?.[0]?.since ?? null };
  };
  const oldestLab = async (statuses: readonly string[]): Promise<Counted> => {
    const { data, count, error } = await supabase
      .from("lab_orders")
      .select("created_at", { count: "exact" })
      .eq("facility_name", facility)
      .in("status", [...statuses])
      .order("created_at")
      .limit(1);
    return { data: data?.map((o) => ({ since: o.created_at })) ?? null, count, error };
  };
  return Promise.all([
    read("verify", async () => {
      const { data, count, error } = await supabase
        .from("medication_orders")
        .select("created_at", { count: "exact" })
        .eq("facility_name", facility)
        .in("status", [...MED_STATUSES.waiting])
        .order("created_at")
        .limit(1);
      return { data: data?.map((o) => ({ since: o.created_at })) ?? null, count, error };
    }),
    read("collect", () => oldestLab(LAB_STATUSES.waiting)),
    read("process", () => oldestLab(LAB_STATUSES.active)),
    read("read", async () => {
      const { data, count, error } = await supabase
        .from("radiology_orders")
        .select("ordered_at", { count: "exact" })
        .eq("facility_name", facility)
        .in("status", [...RAD_STATUSES.waiting])
        .order("ordered_at")
        .limit(1);
      return { data: data?.map((o) => ({ since: o.ordered_at })) ?? null, count, error };
    }),
  ]);
}

interface House {
  facility: string;
  /** Null until they were read. */
  patients: HouseRecord[] | null;
  error: string | null;
  /** Precaution type by MRN; null when it is not known who needs isolation. */
  precautions: Record<string, string> | null;
  backlogs: Backlog[] | null;
}
const nothing = (facility: string): House => ({
  facility,
  patients: null,
  error: null,
  precautions: null,
  backlogs: null,
});

/** The patients and the waiting work of a facility, read again when the page comes back to the front. */
export function useHouse(facility: string) {
  const [house, setHouse] = useState<House>(() => nothing(facility));
  const facilityRef = useRef(facility);

  const reload = useCallback(async () => {
    facilityRef.current = facility;
    const set = (change: Partial<House>) => {
      if (facilityRef.current === facility)
        setHouse((old) => ({
          ...(old.facility === facility ? old : nothing(facility)),
          ...change,
        }));
    };
    const patients = async () => {
      const { data, error } = await loadPatients(facility);
      // Patients that were read before stay on the screen, under the message.
      if (error || !data)
        return set({ error: `The patients could not be read: ${error?.message ?? "no answer"}` });
      set({ patients: data, error: null });
      const inpatients = data
        .filter((p) => p.status === "Admitted" && p.mrn)
        .map((p) => ({ mrn: p.mrn!, snomed_codes: p.snomed_codes }));
      set({ precautions: inpatients.length ? await loadPrecautions(inpatients) : {} });
    };
    await Promise.all([patients(), loadBacklogs(facility).then((backlogs) => set({ backlogs }))]);
  }, [facility]);

  useEffect(() => {
    void reload();
  }, [reload]);
  useVisibilityRefetch(reload);

  return { ...(house.facility === facility ? house : nothing(facility)), reload };
}
