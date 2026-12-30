import { useState } from "react";
import {
  PACKET_STATUSES,
  PACKET_TRANSITIONS,
  STATUS_LABELS,
  TRANSITION_BUTTON_LABELS,
  hasNoConsumerNote,
  hasSingleOperatorNote,
  isTerminalStatus,
  packetTransition,
  transitionBlockers,
  type PacketStatus,
} from "@/lib/vsac-packets";
import { btnDanger, btnNeutral, btnPrimary, inputCls } from "../packet-ui";
import { Field, SubSection, type SectionProps } from "./step-ui";

const NEEDS_NOTE: readonly PacketStatus[] = ["withdrawn", "rejected"];
const CONFIRM: Partial<Record<PacketStatus, string>> = {
  withdrawn: "Withdraw this packet? This is final.",
  rejected: "Record that the VSAC steward rejected this value set? This is final.",
  published:
    "Confirm that VSAC shows this value set as approved and published? (The steward is normally a different person from the author; a single-operator note covers the test phase.)",
};
/**
 * Moves confirmed inside the page instead of a native dialog: a browser agent cannot see or answer a native dialog, and
 * the page then hangs. Final moves (withdraw, reject) keep the native dialog on purpose: those are for a person.
 */
const INLINE_CONFIRM: readonly PacketStatus[] = ["published"];
const MOVE_HELP: Partial<Record<PacketStatus, string>> = {
  authoring_in_vsac: "Use when someone has started the value set in the VSAC Authoring Tool.",
  submitted_for_steward: "Use after the author has submitted it for steward review in VSAC.",
  published:
    "Only after a VSAC steward has approved and published it in VSAC. This records that fact. It does not publish anything.",
  imported: "Needs the value set to be imported and linked first (section 4).",
  bound: "Needs a binding or a “no consumer:” note first (section 5).",
};

export function StatusSection({ packet, actor, busy, run }: SectionProps) {
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState<PacketStatus | null>(null);
  const forward = PACKET_TRANSITIONS[packet.status];
  const others = PACKET_STATUSES.filter((s) => s !== packet.status && !forward.includes(s));

  const rowFor = (to: PacketStatus) => {
    const blockers = transitionBlockers(packet, to, note);
    const needsNote = NEEDS_NOTE.includes(to) && blockers.length === 0 && note.trim() === "";
    const disabled = blockers.length > 0 || needsNote || busy !== null;
    const reason =
      blockers.length > 0
        ? blockers.join(" ")
        : needsNote
          ? "Write a note above explaining why."
          : (MOVE_HELP[to] ?? "Allowed now.");
    const reasonId = `why-${to}`;
    const key = `transition:${to}`;
    return (
      <li
        key={to}
        data-testid={`transition-${to}`}
        data-allowed={String(blockers.length === 0)}
        className="flex flex-wrap items-start gap-x-3 gap-y-1"
      >
        <button
          type="button"
          className={NEEDS_NOTE.includes(to) ? btnDanger : btnPrimary}
          disabled={disabled}
          aria-describedby={reasonId}
          onClick={() => {
            const msg = CONFIRM[to];
            if (msg && INLINE_CONFIRM.includes(to)) {
              if (confirming !== to) {
                setConfirming(to);
                return;
              }
              setConfirming(null);
            } else if (msg && !window.confirm(msg)) return;
            // For "bound" via a no-consumer note, pass the note along so the DB can see it.
            const sendNote =
              note.trim() ||
              (to === "bound" && hasNoConsumerNote(packet.notes)
                ? (packet.notes ?? "").trim()
                : "") ||
              null;
            void run(
              key,
              () => packetTransition({ packetId: packet.id, to, actor, note: sendNote }),
              `Status is now ${STATUS_LABELS[to]}.`,
            ).then((ok) => {
              if (ok) setNote("");
            });
          }}
        >
          {busy === key ? "Saving…" : TRANSITION_BUTTON_LABELS[to]}
        </button>
        <span
          id={reasonId}
          data-testid={`why-${to}`}
          className={`min-w-[12rem] flex-1 text-xs ${blockers.length > 0 ? "text-ink-3" : "text-ink-2"}`}
        >
          {reason}
        </span>
        {confirming === to && (
          <div
            role="alertdialog"
            aria-label="Confirm"
            data-testid={`confirm-${to}`}
            className="basis-full border-l-2 border-warning bg-warning-soft p-2 text-sm text-ink"
          >
            <p>{CONFIRM[to]}</p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className={btnPrimary}
                data-testid={`confirm-${to}-yes`}
                disabled={busy !== null}
                onClick={() => {
                  setConfirming(null);
                  const sendNote = note.trim() || null;
                  void run(
                    key,
                    () => packetTransition({ packetId: packet.id, to, actor, note: sendNote }),
                    `Status is now ${STATUS_LABELS[to]}.`,
                  ).then((ok) => {
                    if (ok) setNote("");
                  });
                }}
              >
                Yes, VSAC shows it published
              </button>
              <button
                type="button"
                className={btnNeutral}
                data-testid={`confirm-${to}-cancel`}
                onClick={() => setConfirming(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </li>
    );
  };

  return (
    <SubSection
      id="status"
      title="2. Move the status"
      intro={
        <>
          Current status:{" "}
          <strong data-testid="current-status">{STATUS_LABELS[packet.status]}</strong>
          {hasSingleOperatorNote(packet.notes) && (
            <span data-testid="single-operator-tag" className="ml-1 font-semibold text-ink">
              Single operator (test phase)
            </span>
          )}
          . Moves follow a fixed order and the database checks every one again. A move that is not
          allowed, or whose requirements are not met, is disabled and says why.
        </>
      }
    >
      {isTerminalStatus(packet.status) ? (
        <p className="text-sm text-ink-2" data-testid="status-terminal">
          This packet is {STATUS_LABELS[packet.status]}, which is final. No further moves are
          possible.
        </p>
      ) : (
        <>
          <Field label="Note for the audit trail (required to withdraw or reject)">
            {(id) => (
              <input
                id={id}
                type="text"
                className={inputCls}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
          </Field>
          <ul className="space-y-2" data-testid="transition-list">
            {forward.map(rowFor)}
          </ul>
          <details open className="text-xs text-ink-2">
            <summary className="cursor-pointer font-semibold">
              Moves that are not possible from {STATUS_LABELS[packet.status]} ({others.length})
            </summary>
            <ul className="mt-2 space-y-2" data-testid="transition-list-blocked">
              {others.map(rowFor)}
            </ul>
          </details>
        </>
      )}
    </SubSection>
  );
}
