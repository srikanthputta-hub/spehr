import { useCallback, useEffect, useState } from "react";
import { DataGate } from "@/components/chart/DataGate";
import { medName, statusText } from "@/components/chart/logic/mar";
import { testStatus } from "@/components/chart/logic/orders";
import { groupClass, tdClass, thClass } from "@/components/chart/styles";
import type { MedRow, PatientRecord } from "@/components/chart/types";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { formatDateTime } from "@/lib/format";
import { listName } from "@/lib/patient-name";

interface Open {
  id: string;
  kind: "Laboratory" | "Medications";
  name: string;
  status: string;
  at: string | null;
}

async function loadOpen(mrn: string): Promise<Open[]> {
  const [labs, meds] = await Promise.all([
    supabase
      .from("lab_orders")
      .select("id, test_type, status, created_at")
      .eq("patient_mrn", mrn)
      .in("status", ["Ordered", "Processing", "ORDERED", "PROCESSING"])
      .order("created_at", { ascending: false }),
    supabase
      .from("medication_orders")
      .select("*")
      .eq("patient_mrn", mrn)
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
  const failed = labs.error ?? meds.error;
  if (failed) throw new Error(failed.message);
  return [
    ...(labs.data ?? []).map((l) => ({
      id: l.id,
      kind: "Laboratory" as const,
      name: l.test_type ?? "Laboratory test",
      status: testStatus(l.status),
      at: l.created_at,
    })),
    ...(meds.data ?? []).map((m) => ({
      id: m.id,
      kind: "Medications" as const,
      name: [medName(m as MedRow), m.dose].filter(Boolean).join(" "),
      status: statusText(m.status),
      at: m.created_at,
    })),
  ];
}

/** Laboratory tests and medications of this patient that somebody still has to finish. */
export function WorkloadDialog({
  patient,
  onClose,
}: {
  patient: PatientRecord;
  onClose: () => void;
}) {
  const { mrn } = patient;
  const [rows, setRows] = useState<Open[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    loadOpen(mrn).then(
      (r) => {
        setRows(r);
        setError(null);
      },
      (e: Error) => setError(e.message),
    );
  }, [mrn]);
  useEffect(load, [load]);

  return (
    <ModalDialog
      title={`Open work: ${listName(patient)}`}
      size="xl"
      onClose={onClose}
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      <DataGate
        data={{ rows, error, reload: load }}
        what="Open work"
        empty="No laboratory test or medication order is waiting."
      >
        {(open) => (
          <table className="w-full" aria-label="Open work">
            <thead>
              <tr>
                <th className={thClass}>Order</th>
                <th className={thClass}>Status</th>
                <th className={thClass}>Ordered</th>
              </tr>
            </thead>
            {(["Laboratory", "Medications"] as const).map((kind) => {
              const mine = open.filter((o) => o.kind === kind);
              return (
                <tbody key={kind}>
                  <tr>
                    <th colSpan={3} scope="rowgroup" className={groupClass}>
                      {kind} ({mine.length})
                    </th>
                  </tr>
                  {mine.map((o) => (
                    <tr key={o.id}>
                      <th scope="row" className={`${tdClass} text-left font-semibold`}>
                        {o.name}
                      </th>
                      <td className={tdClass}>{o.status}</td>
                      <td className={`${tdClass} whitespace-nowrap tabular-nums`}>
                        {formatDateTime(o.at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              );
            })}
          </table>
        )}
      </DataGate>
    </ModalDialog>
  );
}
