import { useEffect, useState } from "react";
import { EmptyState } from "@/components/common/EmptyState";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import { ModalDialog } from "@/components/common/ModalDialog";
import { StatusBadge } from "@/components/common/StatusBadge";
import { supabase } from "@/integrations/supabase/client";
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
  }, [patient.mrn]);

  const total = labs.length + meds.length;

  return (
    <ModalDialog
      title={`Current Workload — ${fullName}`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded border border-border bg-card hover:bg-muted"
          >
            Close
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {loading ? (
          <CardSkeleton lines={4} />
        ) : total === 0 ? (
          <EmptyState description={`No pending labs or medication orders for ${fullName}.`} />
        ) : (
          <>
            <section>
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold mb-1.5">
                Pending Labs · {labs.length}
              </div>
              {labs.length === 0 ? (
                <div className="text-xs text-muted-foreground italic px-1">None</div>
              ) : (
                <ul className="divide-y divide-border border border-border rounded">
                  {labs.map((l) => (
                    <li
                      key={l.id}
                      className="px-3 py-1.5 flex items-center justify-between text-xs"
                    >
                      <span className="text-foreground">{l.test_type ?? "—"}</span>
                      <StatusBadge status="warning" label={l.status ?? "—"} />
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
                <div className="text-xs text-muted-foreground italic px-1">None</div>
              ) : (
                <ul className="divide-y divide-border border border-border rounded">
                  {meds.map((m) => (
                    <li
                      key={m.id}
                      className="px-3 py-1.5 flex items-center justify-between text-xs"
                    >
                      <span className="text-foreground">
                        <span className="font-medium">{m.name ?? "—"}</span>
                        {m.dose ? (
                          <span className="text-muted-foreground ml-1">· {m.dose}</span>
                        ) : null}
                      </span>
                      <StatusBadge status="warning" label={m.status ?? "—"} />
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
