import { useState } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDischargeDialog } from "@/components/worklists/ConfirmDischargeDialog";
import { dischargePatientViaWorker } from "@/lib/discharge-patient";
import { useFacility } from "@/lib/facility-context";
import { readDraft, saveDraft } from "@/components/chart/discharge-draft";
import type { PatientRecord } from "@/components/chart/types";

/**
 * Discharge from the chart: the shared checklist, which an unacknowledged critical result blocks, the reason, and the
 * clinician's own discharge note.
 */
export function DischargeDialog({
  patient,
  onClose,
  onDone,
}: {
  patient: PatientRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  const { activeRole } = useFacility();
  // The note starts empty: nothing about the patient's condition or follow-up is written before a clinician does.
  const [summary, setSummary] = useState(() => readDraft(patient.mrn));
  const name = [patient.first_name, patient.last_name].filter(Boolean).join(" ") || "Patient";

  const discharge = async () => {
    try {
      // The worker writes the DISCHARGE_SUMMARY note and the FHIR documents and frees the bed. An empty note leaves
      // the narrative to the chart data.
      const result = await dischargePatientViaWorker({
        mrn: patient.mrn,
        clinicianSummary: summary.trim() || null,
      });
      if (!result.ok) throw new Error(result.reason ?? "The discharge service returned an error");
      saveDraft(patient.mrn, "");
      toast.success("Patient discharged", { description: `${name} · ${patient.mrn}` });
      onDone();
    } catch (e) {
      toast.error("Could not discharge", {
        description: (e as { message?: string } | null)?.message,
      });
    }
  };

  return (
    <ConfirmDischargeDialog
      patient={{ mrn: patient.mrn, name, room: patient.room }}
      role={activeRole === "MD" ? "MD" : "RN"}
      onCancel={onClose}
      onAuthorized={discharge}
    >
      <div className="space-y-1.5">
        <Label htmlFor="discharge-summary">Discharge summary (unsigned draft)</Label>
        <Textarea
          id="discharge-summary"
          rows={5}
          value={summary}
          onChange={(e) => {
            setSummary(e.target.value);
            saveDraft(patient.mrn, e.target.value);
          }}
          placeholder="Condition at discharge, hospital course, follow-up and return precautions."
        />
        <p className="text-xs text-muted-foreground">
          Kept in this browser tab until the discharge, and included in the printed chart summary.
        </p>
      </div>
    </ConfirmDischargeDialog>
  );
}
