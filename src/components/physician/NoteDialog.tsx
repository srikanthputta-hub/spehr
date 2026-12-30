import { useState } from "react";
import { toast } from "sonner";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";

/** The simulation has one signature PIN for everyone. */
const SIGNATURE_PIN = "1234";

/** A progress note, written and signed in one step. */
export function NoteDialog({
  patient,
  author,
  onClose,
}: {
  patient: { mrn: string; name: string };
  author: { name: string; roleLabel: string };
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [pin, setPin] = useState("");
  const [saving, setSaving] = useState(false);

  const sign = async () => {
    if (pin !== SIGNATURE_PIN) {
      toast.error("The note was not signed", {
        description: `The signature PIN in this simulation is ${SIGNATURE_PIN}.`,
      });
      return;
    }
    setSaving(true);
    const { error } = await supabase.from("provider_notes").insert({
      patient_mrn: patient.mrn,
      author_name: author.name,
      author_role: author.roleLabel,
      author_id: author.name,
      note_type: "Progress Note",
      content: text.trim(),
      signed_at: new Date().toISOString(),
      created_by_type: "human",
    });
    setSaving(false);
    if (error) {
      toast.error("The note was not saved", { description: error.message });
      return;
    }
    toast.success("Progress note signed", { description: `${patient.name}, ${patient.mrn}` });
    onClose();
  };

  return (
    <ModalDialog
      title="Progress note"
      description={`${patient.name}, ${patient.mrn}`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving || !text.trim() || !pin} onClick={() => void sign()}>
            {saving ? "Signing…" : "Sign note"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="note-text">Note</Label>
          <Textarea
            id="note-text"
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Subjective, objective, assessment, plan"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="note-pin">Signature PIN</Label>
          <Input
            id="note-pin"
            type="password"
            autoComplete="off"
            className="w-40"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
          />
        </div>
        <p className="text-xs text-ink-3">
          Signed as {author.name}. A signed note cannot be changed.
        </p>
      </div>
    </ModalDialog>
  );
}
