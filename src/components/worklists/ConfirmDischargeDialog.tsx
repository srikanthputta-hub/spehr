import { useState, type ReactNode } from "react";
import { LogOut } from "lucide-react";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useActiveStaff } from "@/lib/facility-context";
import { authorizeDischarge } from "@/lib/worklist-data";
import { DischargeChecklist } from "./DischargeChecklist";
import { toastError } from "./undo-toast";

/** Discharge from the nursing board or the chart: the checklist, then a reason, then the confirmation. */
export function ConfirmDischargeDialog({
  patient,
  onCancel,
  onAuthorized,
  role = "RN",
  children,
}: {
  patient: { mrn: string; name: string; room: string | null };
  onCancel: () => void;
  /** Called once the checks passed again and the reason is on record. The dialog stays busy until it settles. */
  onAuthorized: () => void | Promise<void>;
  /** Whose name the checks and the reason are recorded under. */
  role?: "RN" | "MD";
  /** More to fill in, shown after the reason. */
  children?: ReactNode;
}) {
  const staff = useActiveStaff(role);
  const [ready, setReady] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    setBusy(true);
    try {
      await authorizeDischarge(patient.mrn, reason, { name: staff.name, role });
    } catch (e) {
      toastError("Discharge stopped", e);
      setBusy(false);
      return;
    }
    await onAuthorized();
    setBusy(false);
  };

  return (
    <ModalDialog
      title="Discharge patient?"
      description={`${patient.name}, ${patient.mrn}, room ${patient.room ?? "—"}`}
      icon={<LogOut className="h-4 w-4" aria-hidden="true" />}
      size="lg"
      onClose={onCancel}
      footer={
        <>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={!ready || !reason.trim() || busy}
            onClick={() => void confirm()}
          >
            {busy ? "Checking…" : "Discharge"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <DischargeChecklist mrn={patient.mrn} role={role} onReady={setReady} />
        <div className="grid gap-1.5">
          <Label htmlFor="discharge-reason">Reason for discharge (required)</Label>
          <Textarea
            id="discharge-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="For example: goals met, discharged home with spouse"
          />
        </div>
        {children}
        <p className="text-xs text-muted-foreground">
          This removes the patient from the floor census, frees the bed and files the discharge
          summary. It cannot be undone.
        </p>
      </div>
    </ModalDialog>
  );
}
