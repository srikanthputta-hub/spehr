import { useId, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useActiveStaff } from "@/lib/facility-context";
import { PacketApiError, markAuthored, type VsacPacket } from "@/lib/vsac-packets";
import { AGENT_AUTHOR_NAME } from "@/lib/vsac-chrome-guide";
import { btnPrimary, inputCls } from "@/components/admin/dictionary/packet-ui";

/**
 * The only control on a To-author page. Calls `packet_mark_authored`; on success the packet is
 * in "authoring_in_vsac", so it leaves To author, and we go back to the board where it now
 * shows under Authored. The database re-checks everything (ready, verified, questions decided).
 *
 * `actor` is the device-wide Admin staff name (a claimed identity: this app has no sign-in).
 * `author` is whatever is typed here, defaulting to the browser agent's name.
 */
export function MarkAuthoredPanel({ packet }: { packet: VsacPacket }) {
  const actor = useActiveStaff("Admin").name;
  const navigate = useNavigate();
  const authorId = useId();
  const noteId = useId();
  const hintId = useId();
  const [author, setAuthor] = useState(AGENT_AUTHOR_NAME);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; setup: boolean } | null>(null);

  const blank = author.trim() === "";
  const disabled = busy || blank;
  const hint = busy
    ? "Saving…"
    : blank
      ? "Enter who authored it to enable the button."
      : "Click only after the value set is saved as a draft in VSAC.";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    setBusy(true);
    setError(null);
    try {
      await markAuthored({ packetId: packet.id, author, actor, note });
      toast.success(`Marked as authored: ${packet.title}`);
      await navigate({ to: "/system-admin", search: { tab: "dictionary", subtab: "autoterm" } });
    } catch (err) {
      const setup = err instanceof PacketApiError && err.migrationMissing;
      setError({
        text: setup
          ? "Setup not finished: the database does not have the Mark as authored function yet."
          : err instanceof Error
            ? err.message
            : String(err),
        setup,
      });
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="mark-authored-heading"
      data-testid="mark-authored"
      data-field="mark_authored"
      className="rounded-xl border-2 border-sky-300 bg-sky-50/50 p-4"
    >
      <h3 id="mark-authored-heading" className="text-base font-semibold text-slate-900">
        Mark as authored
      </h3>
      <form onSubmit={submit} className="mt-2 space-y-3" aria-describedby={hintId}>
        <div className="space-y-1">
          <label htmlFor={authorId} className="block text-xs font-semibold text-slate-700">
            Authored by
          </label>
          <input
            id={authorId}
            name="authored_by"
            data-testid="authored-by-input"
            className={inputCls}
            value={author}
            maxLength={200}
            onChange={(e) => setAuthor(e.target.value)}
            disabled={busy}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={noteId} className="block text-xs font-semibold text-slate-700">
            Note (optional)
          </label>
          <textarea
            id={noteId}
            name="note"
            data-testid="authored-note-input"
            className={inputCls}
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={busy}
          />
        </div>
        {error && (
          <div
            role="alert"
            data-testid="mark-authored-error"
            data-setup={String(error.setup)}
            className="rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-800"
          >
            {error.text}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            data-testid="mark-authored-button"
            className={btnPrimary}
            disabled={disabled}
            aria-describedby={hintId}
          >
            Mark as authored
          </button>
          <span id={hintId} className="text-xs text-slate-600" data-testid="mark-authored-hint">
            {hint}
          </span>
        </div>
      </form>
    </section>
  );
}
