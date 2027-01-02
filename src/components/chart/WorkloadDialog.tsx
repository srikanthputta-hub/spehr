import { useEffect, useState } from "react";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import { ModalDialog } from "@/components/common/ModalDialog";
import { StatusBadge } from "@/components/common/StatusBadge";
import { sentence } from "@/components/chart/patient-fields";
import { supabase } from "@/integrations/supabase/client";
import { readFailed } from "@/lib/read-error";
import type { PatientRecord } from "@/components/chart/types";

export function WorkloadDialog({
  patient,
  onClose,
}: {
  patient: PatientRecord;
  onClose: () => void;
}) {
  const fullName =
    `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || "Unknown Patient";
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [labs, setLabs] = useState<
    Array<{ id: string; test_type: string | null; status: string | null }>
  >([]);
  const [meds, setMeds] = useState<
    Array<{ id: string; name: string | null; dose: string | null; status: string | null }>
  >([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const [labsRes, medsRes] = await Promise.all([
        supabase
          .from("lab_orders")
          .select("id, test_type, status")
          .eq("patient_mrn", patient.mrn)
          .in("status", ["Ordered", "Processing", "ORDERED", "PROCESSING"])
          .order("created_at", { ascending: false }),
        supabase
          .from("medication_orders")
          .select("*")
          .eq("patient_mrn", patient.mrn)
          .in("status", [
            "Ordered",
            "Pending Verification",
            "Dispensed",
            "ORDERED",
            "PENDING_VERIFICATION",
            "DISPENSED",
          ])
          .order("created_at", { ascending: false }),
      ]);
      if (cancelled) return;
      const failed = labsRes.error ?? medsRes.error;
      setError(failed && readFailed("The pending orders", failed));
      setLabs(
        (labsRes.data ?? []).map((r) => ({
          id: r.id,
          test_type: r.test_type ?? null,
          status: r.status ?? null,
        })),
      );
      setMeds(
        (medsRes.data ?? []).map((r) => ({
          id: r.id,
          name: r.medication_name ?? r.drug_name ?? r.drug ?? r.name ?? null,
          dose: r.dose ?? null,
          status: r.status ?? null,
        })),
      );
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [patient.mrn, attempt]);

  const total = labs.length + meds.length;

  return (
    <ModalDialog
      title={`Current Workload — ${fullName}`}
      size="lg"
      onClose={onClose}
      footer={
        <button
          type="button"
          onClick={onClose}
          className="h-9 rounded-md border border-border bg-card px-4 text-[max(0.8125rem,11px)] font-semibold hover:bg-muted"
        >
          Close
        </button>
      }
    >
      <div className="space-y-4">
        {loading ? (
          <CardSkeleton lines={4} />
        ) : error ? (
          <InlineError message={error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : total === 0 ? (
          <EmptyState
            className="py-8"
            description={`No pending labs or medication orders for ${fullName}.`}
          />
        ) : (
          <>
            <section>
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold mb-1.5">
                Pending Labs · {labs.length}
              </div>
              {labs.length === 0 ? (
                <div className="text-[max(0.8125rem,11px)] text-muted-foreground">None</div>
              ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-md border border-border">
                  {labs.map((l) => (
                    <li
                      key={l.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-[max(0.8125rem,11px)]"
                    >
                      <span className="text-foreground">{l.test_type ?? "—"}</span>
                      <StatusBadge status="warning" label={sentence(l.status) || "—"} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section>
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold mb-1.5">
                Pending Medications · {meds.length}
              </div>
              {meds.length === 0 ? (
                <div className="text-[max(0.8125rem,11px)] text-muted-foreground">None</div>
              ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-md border border-border">
                  {meds.map((m) => (
                    <li
                      key={m.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-[max(0.8125rem,11px)]"
                    >
                      <span className="text-foreground">
                        <span className="font-medium">{m.name ?? "—"}</span>
                        {m.dose ? (
                          <span className="text-muted-foreground ml-1">· {m.dose}</span>
                        ) : null}
                      </span>
                      <StatusBadge status="warning" label={sentence(m.status) || "—"} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </ModalDialog>
  );
}
