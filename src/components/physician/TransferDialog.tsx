import { useState } from "react";
import { toast } from "sonner";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";

const DESTINATIONS = [
  "Memorial Hospital",
  "St. Jude Medical Center",
  "City General Infirmary",
  "County Health Pavilion",
  "Srik Health Clinic",
  "Outside Network",
] as const;

/** Asks for a move to another facility. An administrator approves it; until then the patient stays. */
export function TransferDialog({
  patient,
  physician,
  onClose,
}: {
  patient: { mrn: string; name: string };
  physician: { name: string; facility: string };
  onClose: () => void;
}) {
  const [destination, setDestination] = useState<string>(
    DESTINATIONS.find((d) => d !== physician.facility) ?? "Outside Network",
  );
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);

  const submit = async () => {
    setSending(true);
    const { error } = await supabase.from("patient_transfers").insert({
      patient_mrn: patient.mrn,
      patient_name: patient.name,
      source_facility: physician.facility,
      destination_facility: destination,
      requesting_physician: physician.name,
      reason_for_transfer: reason.trim(),
      status: "Pending Approval",
    });
    setSending(false);
    if (error) {
      toast.error("The transfer was not requested", { description: error.message });
      return;
    }
    toast.success("Transfer requested", { description: "An administrator has to approve it." });
    onClose();
  };

  return (
    <ModalDialog
      title="Request transfer"
      description={`${patient.name}, ${patient.mrn}, now at ${physician.facility}`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={sending || !reason.trim() || destination === physician.facility}
          >
            {sending ? "Sending…" : "Send request"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="transfer-to">Transfer to</Label>
          <select
            id="transfer-to"
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
            className="h-8 w-full rounded-md border border-input bg-surface px-2 text-sm"
          >
            {DESTINATIONS.map((d) => (
              <option key={d} value={d} disabled={d === physician.facility}>
                {d}
                {d === physician.facility ? " (current)" : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="transfer-reason">Clinical reason (required)</Label>
          <Textarea
            id="transfer-reason"
            rows={4}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="For example: needs trauma surgery, which is not available here"
          />
        </div>
        <p className="text-xs text-ink-3">
          Requested by {physician.name}. The patient stays here until an administrator approves.
        </p>
      </div>
    </ModalDialog>
  );
}
