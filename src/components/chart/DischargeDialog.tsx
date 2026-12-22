import { Loader2, LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ModalDialog } from "@/components/common/ModalDialog";
import { supabase } from "@/integrations/supabase/client";
import { dischargePatientViaWorker } from "@/lib/discharge-patient";
import type { PatientRecord } from "@/components/chart/types";

export function DischargeDialog({
  patient,
  onClose,
  onDone,
}: {
  patient: PatientRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  // The note starts empty: nothing about the patient's condition or follow-up is written before a clinician does.
  const [summary, setSummary] = useState("");
  const [pendingLabs, setPendingLabs] = useState<string[] | null>(null);
  const [resultsReviewed, setResultsReviewed] = useState(false);
  const [medsReconciled, setMedsReconciled] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void supabase
      .from("lab_orders")
      .select("test_type, status")
      .eq("patient_mrn", patient.mrn)
      .then(({ data }) => {
        if (cancelled || !data) return;
        setPendingLabs(
          data
            .filter((r) => !/^(reported|resulted|completed|cancelled)$/i.test(r.status ?? ""))
            .map((r) => r.test_type),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [patient.mrn]);

  const submit = async () => {
    setSubmitting(true);
    try {
      // Route through ghost-discharge-worker so the DISCHARGE_SUMMARY note,
      // FHIR Composition (with real meds/labs) and DocumentReference all get
      // built headlessly. An empty note leaves the narrative to the chart data.
      const clinicianSummary = summary.trim() || null;
      const result = await dischargePatientViaWorker({ mrn: patient.mrn, clinicianSummary });
      if (!result.ok) throw new Error(result.reason ?? "discharge_failed");
      toast.success(`${patient.first_name ?? "Patient"} ${patient.last_name ?? ""} discharged`);
      onDone();
    } catch (e: any) {
      toast.error(e.message ?? "Failed to discharge");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      title="Discharge Patient"
      size="md"
      onClose={onClose}
      footer={
        <>
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded border border-slate-300 bg-white hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            disabled={submitting || !resultsReviewed || !medsReconciled}
            onClick={submit}
            className="px-3 py-1.5 text-xs rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 inline-flex items-center gap-1"
          >
            {submitting ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <LogOut className="h-3 w-3" />
            )}{" "}
            Confirm Discharge
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="text-xs text-slate-700">
          <span className="font-semibold">
            {patient.first_name} {patient.last_name}
          </span>{" "}
          · MRN {patient.mrn} · Room {patient.room ?? "—"}
        </div>
        <div>
          <label className="text-[11px] text-slate-600 uppercase tracking-wider">
            Discharge Summary
          </label>
          <textarea
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            rows={5}
            placeholder="Unsigned draft. Condition at discharge, hospital course, follow-up and return precautions."
            className="w-full mt-1 border border-slate-300 rounded px-2 py-1.5 text-sm"
          />
        </div>
        <fieldset className="space-y-1.5 text-[12px] text-slate-800">
          <legend className="text-[11px] uppercase tracking-wider text-slate-600">
            Before discharge (required)
          </legend>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={resultsReviewed}
              onChange={(e) => setResultsReviewed(e.target.checked)}
            />
            <span>
              Pending results reviewed and follow-up assigned.{" "}
              <span className="text-slate-600">
                {pendingLabs === null
                  ? "Checking for pending results…"
                  : pendingLabs.length === 0
                    ? "No laboratory results are pending."
                    : `Pending: ${pendingLabs.join(", ")}.`}
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={medsReconciled}
              onChange={(e) => setMedsReconciled(e.target.checked)}
            />
            <span>Home and inpatient medications reconciled.</span>
          </label>
        </fieldset>
        <div className="text-[11px] rounded px-2 py-1.5 border bg-warning-soft border-warning/30 text-warning">
          This will mark the patient as discharged and sync across every dashboard.
        </div>
      </div>
    </ModalDialog>
  );
}
