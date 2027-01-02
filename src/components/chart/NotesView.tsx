import { Brain, Plus, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { differentialNote } from "@/lib/clinical-scenarios";
import { formatDateTime } from "@/lib/format";
import { useChart } from "@/components/chart/chart-context";
import { signatureOf } from "@/components/chart/logic/notes";
import { DataGate } from "@/components/chart/DataGate";
import { pendingStore } from "@/components/chart/pending-store";
import { panelClass } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

export function NotesView({ mrn, patient }: { mrn: string; patient: PatientRecord }) {
  const { notes } = useChart();
  const [showForm, setShowForm] = useState(false);
  const [noteType, setNoteType] = useState("Progress Note");
  const [content, setContent] = useState("");

  const saveDraft = () => {
    if (!content.trim()) {
      toast.error("Note content is required");
      return;
    }
    const snapshotType = noteType;
    const snapshotContent = content.trim();
    pendingStore.add({
      label: /note$/i.test(snapshotType) ? snapshotType : `${snapshotType} note`,
      commit: async (signer) => {
        const { error } = await supabase.from("provider_notes").insert({
          patient_mrn: mrn,
          note_type: snapshotType,
          content: snapshotContent,
          author_name: signer.name,
          author_role: signer.role,
          author_id: signer.name,
          created_by_type: "human",
          signed_at: new Date().toISOString(),
        });
        if (error) throw error;
        notes.reload();
      },
    });
    toast.success("Draft saved — click Sign on the toolbar to commit");
    setShowForm(false);
    setContent("");
    setNoteType("Progress Note");
  };

  return (
    <div className="space-y-3">
      {/* Rule-based text from the clinical scenario library, not a signed note */}
      <div className="rounded-md border border-border bg-muted/50 p-3">
        <div className="mb-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-purple-600 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-white">
            <Brain className="h-3 w-3" /> Differential · Decision support, unsigned
          </span>
        </div>
        <p className="text-[max(0.75rem,11px)] leading-relaxed text-foreground whitespace-pre-wrap">
          {differentialNote(patient)}
        </p>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          aria-expanded={showForm}
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-md bg-navy text-white px-3 h-9 text-[11px] font-bold uppercase tracking-wider hover:bg-teal-fill transition"
        >
          <Plus className="h-3.5 w-3.5" /> Add Clinical Note
        </button>
      </div>

      {showForm ? (
        <div className={`${panelClass} p-3 space-y-2`}>
          <div className="flex items-center gap-2">
            <label
              htmlFor="note-type"
              className="shrink-0 text-[11px] uppercase tracking-wider text-muted-foreground font-bold"
            >
              Note Type
            </label>
            <select
              id="note-type"
              value={noteType}
              onChange={(e) => setNoteType(e.target.value)}
              className="min-w-0 flex-1 h-9 rounded-md border border-input px-2 text-[max(0.8125rem,11px)] bg-card"
            >
              <option>Progress Note</option>
              <option>Nursing Shift Note</option>
              <option>SBAR Handoff</option>
              <option>Care Plan Update</option>
              <option>Discharge Note</option>
            </select>
          </div>
          <textarea
            aria-label="Note text"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={6}
            placeholder="Document clinical observations, interventions, and patient response…"
            className="block w-full rounded-md border border-input bg-card px-3 py-2 text-[max(0.8125rem,11px)] font-sans"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-md border border-border bg-card px-3 h-9 text-[11px] font-bold uppercase tracking-wider text-foreground hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={saveDraft}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 text-white px-3 h-9 text-[11px] font-bold uppercase tracking-wider hover:bg-emerald-800"
            >
              <ShieldCheck className="h-3.5 w-3.5" /> Save
            </button>
          </div>
        </div>
      ) : null}

      <div className={notes.rows?.length ? "" : panelClass}>
        <DataGate
          data={notes}
          what="Notes"
          empty="No provider notes have been documented for this patient yet."
        >
          {(rows) => (
            <div className="space-y-2">
              {rows.map((n) => {
                const { signed, author } = signatureOf(n);
                return (
                  <article key={n.id} className={`${panelClass} p-3`}>
                    <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border pb-1.5 mb-1.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="shrink-0 whitespace-nowrap rounded bg-navy text-white px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wider">
                          {n.note_type ?? "Note"}
                        </span>
                        <span className="text-[max(0.75rem,11px)] font-semibold text-foreground truncate">
                          {author}
                        </span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {n.author_role ?? ""}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono shrink-0">
                        {signed && <ShieldCheck className="h-3 w-3 text-success" />}
                        {signed ? `Signed ${formatDateTime(n.signed_at)}` : "Not signed"}
                      </div>
                    </header>
                    <p className="text-[max(0.75rem,11px)] text-foreground whitespace-pre-wrap leading-relaxed">
                      {n.content}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </DataGate>
      </div>
    </div>
  );
}
