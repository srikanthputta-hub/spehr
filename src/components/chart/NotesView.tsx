import { Brain, Plus, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/EmptyState";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import { supabase } from "@/integrations/supabase/client";
import { differentialNote } from "@/lib/clinical-scenarios";
import { formatDateTime } from "@/lib/format";
import { useNotes } from "@/components/chart/chart-data";
import { pendingStore } from "@/components/chart/pending-store";
import { panelClass } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

export function NotesView({ mrn, patient }: { mrn: string; patient: PatientRecord }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [rows] = useNotes(mrn, refreshKey);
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
      label: `${snapshotType} note`,
      commit: async () => {
        const { error } = await supabase.from("provider_notes").insert({
          patient_mrn: mrn,
          note_type: snapshotType,
          content: snapshotContent,
          author_name: "Sarah Jenkins",
          author_role: "RN, BSN",
        });
        if (error) throw error;
        setRefreshKey((k) => k + 1);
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
      <div className="rounded-md border border-purple-300 bg-purple-50/70 p-3">
        <div className="mb-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-purple-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
            <Brain className="h-3 w-3" /> Differential · Decision support, unsigned
          </span>
        </div>
        <p className="text-[12.5px] leading-relaxed text-purple-950 whitespace-pre-wrap">
          {differentialNote(patient)}
        </p>
      </div>

      <div className="flex justify-end">
        <button
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded bg-[var(--navy,#0b2545)] text-white px-3 h-8 text-[11px] font-bold uppercase tracking-wider hover:bg-[var(--teal,#13b5b1)] transition"
        >
          <Plus className="h-3.5 w-3.5" /> Add Clinical Note
        </button>
      </div>

      {showForm ? (
        <div className={`${panelClass} p-3 space-y-2`}>
          <div className="flex items-center gap-2">
            <label className="text-[10px] uppercase tracking-widest text-slate-500 font-bold w-24">
              Note Type
            </label>
            <select
              value={noteType}
              onChange={(e) => setNoteType(e.target.value)}
              className="flex-1 h-8 rounded border border-slate-300 px-2 text-[12px] bg-white"
            >
              <option>Progress Note</option>
              <option>Nursing Shift Note</option>
              <option>SBAR Handoff</option>
              <option>Care Plan Update</option>
              <option>Discharge Note</option>
            </select>
          </div>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={6}
            placeholder="Document clinical observations, interventions, and patient response…"
            className="w-full rounded border border-slate-300 p-2 text-[12px] font-sans focus:outline-none focus:ring-1 focus:ring-[var(--teal,#13b5b1)]"
          />
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setShowForm(false)}
              className="rounded border border-slate-300 bg-white px-3 h-8 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              onClick={saveDraft}
              className="inline-flex items-center gap-1.5 rounded bg-emerald-700 text-white px-3 h-8 text-[11px] font-bold uppercase tracking-wider hover:bg-emerald-800"
            >
              <ShieldCheck className="h-3.5 w-3.5" /> Save
            </button>
          </div>
        </div>
      ) : null}

      {rows === null ? (
        <div className="p-3">
          <CardSkeleton lines={2} />
        </div>
      ) : rows.length === 0 ? (
        <div className={panelClass}>
          <EmptyState description="No provider notes have been documented for this patient yet." />
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((n) => (
            <article key={n.id} className={`${panelClass} p-3`}>
              <header className="flex items-center justify-between border-b border-slate-200 pb-1.5 mb-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="rounded bg-[var(--navy,#0b2545)] text-white px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                    {n.note_type ?? "Note"}
                  </span>
                  <span className="text-[12px] font-semibold text-slate-800 truncate">
                    {n.author_name ?? "Unknown"}
                  </span>
                  <span className="text-[10.5px] text-slate-500">{n.author_role ?? ""}</span>
                </div>
                <div className="flex items-center gap-1.5 text-[10.5px] text-slate-500 font-mono shrink-0">
                  <ShieldCheck className="h-3 w-3 text-emerald-600" />
                  Signed {formatDateTime(n.signed_at)}
                </div>
              </header>
              <p className="text-[12.5px] text-slate-800 whitespace-pre-wrap leading-relaxed">
                {n.content}
              </p>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
