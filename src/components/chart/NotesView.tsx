import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { differentialNote } from "@/lib/clinical-scenarios";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { useChart, useMinuteClock } from "@/components/chart/chart-context";
import { DataGate, EmptyLine } from "@/components/chart/DataGate";
import { ListReader, ListRow, ReaderHead } from "@/components/chart/ListReader";
import { signatureOf } from "@/components/chart/logic/notes";
import { pendingStore } from "@/components/chart/pending-store";
import type { NoteRow } from "@/components/chart/types";
import { Section } from "@/components/chart/WidgetHeader";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const NOTE_TYPES = [
  "Progress Note",
  "Nursing Shift Note",
  "SBAR Handoff",
  "Care Plan Update",
  "Discharge Note",
];
const NEW = "new";
const SUPPORT = "support";

/** Notes on the left, the chosen one on the right; a new one is written where the others are read. */
export function NotesView() {
  const { notes, patient } = useChart();
  const now = useMinuteClock();
  const [open, setOpen] = useState<string | null>(null);
  const [type, setType] = useState("");
  const [draft, setDraft] = useState({ type: NOTE_TYPES[0], content: "" });

  const rows = notes.rows ?? [];
  const types = [...new Set(rows.map((n) => n.note_type ?? "Note"))].sort();
  const listed = rows.filter((n) => !type || (n.note_type ?? "Note") === type);
  const current =
    rows.find((n) => n.id === open) ?? listed.find((n) => signatureOf(n).signed) ?? listed[0];
  const showing = open === NEW || open === SUPPORT ? open : (current?.id ?? null);

  const save = () => {
    const content = draft.content.trim();
    if (!content) {
      toast.error("Note content is required");
      return;
    }
    pendingStore.add({
      label: draft.type,
      commit: async (signer) => {
        const { error } = await supabase.from("provider_notes").insert({
          patient_mrn: patient.mrn,
          note_type: draft.type,
          content,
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
    toast.success("Draft saved. Choose Sign above to file it.");
    setDraft({ type: NOTE_TYPES[0], content: "" });
    setOpen(null);
  };

  return (
    <Section
      id="provider-notes"
      title="Notes"
      actions={
        <>
          {types.length > 1 && (
            <label className="flex items-center gap-1 text-xs">
              Type
              <select
                value={type}
                onChange={(e) => setType(e.target.value)}
                className="h-6 rounded-md border border-line-strong bg-surface px-1 text-ink"
              >
                <option value="">All ({rows.length})</option>
                {types.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button size="sm" className="h-6 print:hidden" onClick={() => setOpen(NEW)}>
            New note
          </Button>
        </>
      }
    >
      <ListReader
        label="Notes"
        chosen={showing}
        readerLabel="Note"
        list={
          <>
            {(open === NEW || draft.content) && (
              <ListRow
                current={open === NEW}
                onChoose={() => setOpen(NEW)}
                title={draft.type}
                end="Draft"
                detail="Being written, not saved"
              />
            )}
            <DataGate
              data={{ ...notes, rows: notes.rows && listed }}
              what="Notes"
              empty="No provider notes have been documented for this patient yet."
            >
              {(shown) =>
                shown.map((n) => {
                  const { signed, author } = signatureOf(n);
                  return (
                    <ListRow
                      key={n.id}
                      current={showing === n.id}
                      onChoose={() => setOpen(n.id)}
                      title={n.note_type ?? "Note"}
                      end={signed ? formatCellTime(n.signed_at, now) : "Not signed"}
                      detail={[author, n.author_role].filter(Boolean).join(", ")}
                    />
                  );
                })
              }
            </DataGate>
            <ListRow
              current={open === SUPPORT}
              onChoose={() => setOpen(SUPPORT)}
              title="Differential"
              detail="Decision support from the simulation, not a note"
            />
          </>
        }
        reader={
          open === NEW ? (
            <Editor
              draft={draft}
              onChange={setDraft}
              onSave={save}
              onCancel={() => {
                setDraft({ type: NOTE_TYPES[0], content: "" });
                setOpen(null);
              }}
            />
          ) : open === SUPPORT ? (
            <>
              <ReaderHead title="Differential">
                Decision support from the simulation. Not a note, and signed by nobody.
              </ReaderHead>
              <p className="max-w-[75ch] whitespace-pre-wrap text-sm leading-relaxed">
                {differentialNote(patient)}
              </p>
            </>
          ) : current ? (
            <Note note={current} />
          ) : (
            <EmptyLine>{notes.rows ? "No note to read." : "Notes are not loaded."}</EmptyLine>
          )
        }
        print={rows.map((n) => (
          <Note key={n.id} note={n} />
        ))}
      />
    </Section>
  );
}

function Note({ note: n }: { note: NoteRow }) {
  const { signed, author } = signatureOf(n);
  return (
    <article className="text-ink">
      <ReaderHead title={n.note_type ?? "Note"}>
        {[author, n.author_role].filter(Boolean).join(", ")} ·{" "}
        {signed ? `Signed ${formatDateTime(n.signed_at)}` : "Not signed"}
      </ReaderHead>
      <p className="max-w-[75ch] whitespace-pre-wrap text-sm leading-relaxed">{n.content}</p>
    </article>
  );
}

function Editor({
  draft,
  onChange,
  onSave,
  onCancel,
}: {
  draft: { type: string; content: string };
  onChange: (d: { type: string; content: string }) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="max-w-[80ch] space-y-2">
      <label className="flex items-center gap-2 text-sm font-semibold">
        Note type
        <select
          value={draft.type}
          onChange={(e) => onChange({ ...draft, type: e.target.value })}
          className="h-8 rounded-md border border-line-strong bg-surface px-2 font-normal"
        >
          {NOTE_TYPES.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <Textarea
        autoFocus
        aria-label="Note"
        rows={14}
        value={draft.content}
        onChange={(e) => onChange({ ...draft, content: e.target.value })}
        placeholder="Document clinical observations, interventions, and patient response."
        className="bg-surface shadow-none"
      />
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-ink-2">Filed after you sign it with your PIN.</p>
        <span className="flex gap-2">
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={onSave}>Save draft</Button>
        </span>
      </div>
    </div>
  );
}
