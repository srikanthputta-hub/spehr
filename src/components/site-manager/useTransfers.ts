import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { transferDeletePatientViaWorker } from "@/lib/transfer-delete-patient";
import { IN_NETWORK_FACILITIES_LIST } from "../../../supabase/functions/_shared/in-network-facilities";

// The transfer-delete-worker checks a destination against this same list.
const IN_NETWORK_FACILITIES = new Set<string>(IN_NETWORK_FACILITIES_LIST);

/** The patient leaves the network, so an approval deletes the record here. */
export const leavesNetwork = (t: Transfer) => !IN_NETWORK_FACILITIES.has(t.destination_facility);

export interface Transfer {
  id: string;
  patient_mrn: string;
  patient_name: string;
  source_facility: string;
  destination_facility: string;
  requesting_physician: string;
  reason_for_transfer: string | null;
  status: string | null;
  created_at: string | null;
  approved_by: string | null;
  failure_reason: string | null;
}
const COLUMNS =
  "id, patient_mrn, patient_name, source_facility, destination_facility, requesting_physician, reason_for_transfer, status, created_at, approved_by, failure_reason";

const PENDING = "Pending Approval";
const messageOf = (e: unknown) =>
  e && typeof e === "object" && "message" in e ? String(e.message) : String(e);

/** The open transfer requests of a facility, and what the site manager does with them. */
export function useTransfers(facility: string, admin: string, onMoved: () => Promise<void>) {
  const [read, setRead] = useState<{ facility: string; rows: Transfer[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actingOn, setActingOn] = useState<string | null>(null);
  const facilityRef = useRef(facility);

  const reload = useCallback(async () => {
    facilityRef.current = facility;
    const { data, error: failed } = await fetchWithTimeout<{
      data: Transfer[] | null;
      error: { message: string } | null;
    }>(
      async () => {
        const res = await supabase
          .from("patient_transfers")
          .select(COLUMNS)
          // "Deleting" and "Failed": approved, but the record was not confirmed as deleted.
          .in("status", [PENDING, "Deleting", "Failed"])
          .or(`source_facility.eq."${facility}",destination_facility.eq."${facility}"`)
          .order("created_at", { ascending: true });
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    );
    if (facilityRef.current !== facility) return;
    setError(failed ? `The transfers could not be read: ${failed.message}` : null);
    if (data) setRead({ facility, rows: data });
  }, [facility]);
  useEffect(() => void reload(), [reload]);

  // Deletes the record of a patient who left the network and leaves the transfer in an end state either way, so that
  // it is never "Approved" with nobody able to see that nothing was deleted.
  const deleteRecord = async (t: Transfer) => {
    const result = await transferDeletePatientViaWorker({ mrn: t.patient_mrn, transferId: t.id });
    // On a retry the record can be gone already, which is what was wanted.
    const alreadyDone = result.reason === "patient_not_found_or_already_deleted";
    const done = (result.ok && result.deleted) || alreadyDone;
    const reason = done
      ? null
      : (result.reason ?? "The deletion of the patient record could not be confirmed.");
    await supabase
      .from("patient_transfers")
      .update({ status: done ? "Completed" : "Failed", failure_reason: reason })
      .eq("id", t.id);
    if (reason) throw new Error(reason);
  };

  /** Moves the record to another facility of the network. */
  const moveRecord = async (t: Transfer) => {
    try {
      const { data, error: failed } = await supabase
        .from("patients")
        .update({ facility_name: t.destination_facility, room: "Holding/ER" })
        .eq("mrn", t.patient_mrn)
        .select("mrn");
      if (failed) throw failed;
      if (!data?.length) throw new Error("The patient record was not found.");
    } catch (e) {
      // Nothing moved, so the request waits again instead of staying approved and out of sight.
      await supabase
        .from("patient_transfers")
        .update({ status: PENDING, approved_by: null, failure_reason: messageOf(e) })
        .eq("id", t.id);
      throw e;
    }
    await supabase.from("patient_transfers").update({ status: "Completed" }).eq("id", t.id);
  };

  /** Only a request that still waits is changed, so two managers cannot both act on it. */
  const decide = async (t: Transfer, change: { status: string; approved_by?: string }) => {
    const { data, error: failed } = await supabase
      .from("patient_transfers")
      .update(change)
      .eq("id", t.id)
      .eq("status", PENDING)
      .select("id");
    if (failed) throw failed;
    if (!data?.length) throw new Error("Another manager has already decided on this transfer.");
  };

  const act = async (t: Transfer, title: string, action: () => Promise<void>) => {
    setActingOn(t.id);
    try {
      await action();
    } catch (e) {
      toast.error(title, { description: messageOf(e) });
    }
    await Promise.all([reload(), onMoved()]);
    setActingOn(null);
  };

  const approve = (t: Transfer) =>
    act(t, "The transfer was not completed", async () => {
      await decide(t, { status: "Approved", approved_by: admin });
      if (leavesNetwork(t)) {
        // Through the worker: the browser may not delete patients, and its attempt would fail without an error.
        await supabase.from("patient_transfers").update({ status: "Deleting" }).eq("id", t.id);
        await deleteRecord(t);
      } else await moveRecord(t);
      toast.success(`${t.patient_name} was transferred to ${t.destination_facility}.`);
    });
  const retry = (t: Transfer) =>
    act(t, "The record was not deleted", async () => {
      await deleteRecord(t);
      toast.success(`${t.patient_name} was transferred to ${t.destination_facility}.`);
    });
  const deny = (t: Transfer) =>
    act(t, "The transfer was not denied", async () => {
      await decide(t, { status: "Denied" });
      toast.success("Transfer denied.");
    });

  const rows = read?.facility === facility ? read.rows : null;
  const out = rows?.filter((t) => t.source_facility === facility) ?? null;
  return {
    /** Out of this facility, the longest wait first. Null until they were read. */
    pending: out && out.filter((t) => t.status === PENDING),
    stuck: out && out.filter((t) => t.status !== PENDING),
    /** To this facility, waiting for the manager of the other one. */
    incoming:
      rows && rows.filter((t) => t.destination_facility === facility && t.status === PENDING),
    error,
    reload,
    actingOn,
    approve,
    retry,
    deny,
  };
}
