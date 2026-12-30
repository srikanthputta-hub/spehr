import { useCallback, useEffect, useRef, useState } from "react";
import { useVisibilityRefetch } from "@/hooks/useVisibilityRefetch";
import { supabase } from "@/integrations/supabase/client";
import { reconcileOrphanedBeds } from "@/lib/admit-patient";
import { precautionsByMrn, type TriggerCode } from "@/lib/patient-codes";
import { loadPublishedValueSetsForConsumer } from "@/lib/value-set-registry";

export interface BedRow {
  id: string;
  room_number: string;
  bed_letter: string;
  status: string | null;
  current_patient_mrn: string | null;
  status_updated_at: string | null;
}

export interface BedPatient {
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  age: number | null;
  gender: string | null;
  assigned_department: string | null;
  code_status: string | null;
  admission_time: string | null;
  target_discharge_at: string | null;
  snomed_codes: string[] | null;
}

interface BedBoardData {
  beds: BedRow[];
  /** By MRN; null when they could not be read. */
  patients: Map<string, BedPatient> | null;
  /** Precaution type by MRN. Null when it is not known who needs isolation, which is not the same as nobody. */
  precautions: Record<string, string> | null;
}

/** Whose recorded diagnoses call for isolation, by the published value set. Null when that cannot be told. */
export async function loadPrecautions(
  patients: Pick<BedPatient, "mrn" | "snomed_codes">[],
): Promise<Record<string, string> | null> {
  try {
    const sets = await loadPublishedValueSetsForConsumer({
      consumer: "Auto Admin — Isolation/Status Flags",
    });
    const codes = sets.find((s) => s.value_set_name === "Isolation Precaution Diagnoses")?.row
      ?.codes;
    if (!Array.isArray(codes) || codes.length === 0) return null;
    const { data, error } = await supabase
      .from("conditions")
      .select("mrn, snomed_code")
      .in(
        "mrn",
        patients.map((p) => p.mrn),
      );
    // The conditions plus the admission codes on the patient's record.
    return error ? null : precautionsByMrn(codes as TriggerCode[], data, patients);
  } catch {
    return null;
  }
}

/** The beds of a facility and who is in them, kept current. */
export function useBedBoard(facility: string) {
  const [data, setData] = useState<BedBoardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancelledRef = useRef(false);

  const load = useCallback(async () => {
    await reconcileOrphanedBeds(facility).catch(() => {});
    const { data: beds, error: failed } = await supabase
      .from("bed_management")
      .select("id, room_number, bed_letter, status, current_patient_mrn, status_updated_at")
      .eq("facility_name", facility)
      .order("room_number", { ascending: true })
      .order("bed_letter", { ascending: true });
    if (cancelledRef.current) return;
    setError(failed ? `The beds could not be read: ${failed.message}` : null);
    // Beds that were read before stay on the screen, under the message.
    if (failed) return;
    const mrns = beds.map((b) => b.current_patient_mrn).filter((m): m is string => !!m);
    if (mrns.length === 0) {
      setData({ beds, patients: new Map(), precautions: {} });
      return;
    }
    const { data: rows, error: noPatients } = await supabase
      .from("patients")
      .select(
        "mrn, first_name, last_name, age, gender, assigned_department, code_status, admission_time, target_discharge_at, snomed_codes",
      )
      .in("mrn", mrns);
    if (cancelledRef.current) return;
    if (noPatients) {
      setError(`The patients in the beds could not be read: ${noPatients.message}`);
      setData((old) => ({
        beds,
        patients: old?.patients ?? null,
        precautions: old?.precautions ?? null,
      }));
      return;
    }
    const patients = new Map(rows.map((p) => [p.mrn, p]));
    // The board does not wait for the isolation check.
    setData((old) => ({ beds, patients, precautions: old?.precautions ?? null }));
    const precautions = await loadPrecautions(rows);
    if (!cancelledRef.current) setData((old) => old && { ...old, precautions });
  }, [facility]);

  useEffect(() => {
    cancelledRef.current = false;
    setData(null);
    void load();
    let ch: ReturnType<typeof supabase.channel> | null = null;
    // removeChannel() ends in this subscribe callback with "CLOSED", so a channel is taken down once only: a second
    // removeChannel from there would call itself without end.
    let tornDown = false;
    const teardown = (channel: ReturnType<typeof supabase.channel>) => {
      if (tornDown) return;
      tornDown = true;
      try {
        void supabase.removeChannel(channel);
      } catch {
        /* already gone */
      }
    };
    const buildChannel = () => {
      tornDown = false;
      const filter = `facility_name=eq.${facility}`;
      const channel = supabase
        .channel(`bed-board-${facility}-${Date.now()}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "bed_management", filter },
          () => void load(),
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "patients", filter },
          () => void load(),
        )
        .subscribe((status) => {
          // "CLOSED" also follows our own teardown, so only a failure starts a new channel.
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            teardown(channel);
            if (ch === channel && !cancelledRef.current) {
              ch = buildChannel();
              // Events may have been missed.
              void load();
            }
          }
        });
      return channel;
    };
    ch = buildChannel();
    // In case the channel is silent.
    const poll = setInterval(() => void load(), 15_000);
    return () => {
      cancelledRef.current = true;
      if (ch) teardown(ch);
      clearInterval(poll);
    };
  }, [facility, load]);

  useVisibilityRefetch(load);

  return { data, error, reload: load };
}
