import { useId, useState } from "react";
import {
  STATUS_LABELS,
  isQuestionDecided,
  packetRecordDecision,
  type ClinicalQuestion,
  type PacketStatus,
} from "@/lib/vsac-packets";
import { btnPrimary, inputCls } from "../packet-ui";
import { Field, SubSection, type SectionProps } from "./step-ui";

/** Statuses in which a clinical decision can still change what gets authored. */
const DECIDABLE_STATUSES: readonly PacketStatus[] = [
  "draft",
  "needs_clinical_decision",
  "ready_to_author",
  "authoring_in_vsac",
  "submitted_for_steward",
];

function QuestionForm({
  q,
  disabledReason,
  actor,
  packet,
  busy,
  run,
}: { q: ClinicalQuestion; disabledReason: string | null } & SectionProps) {
  const [choice, setChoice] = useState<string>("");
  const [custom, setCustom] = useState("");
  const [rationale, setRationale] = useState("");
  const hasOptions = !!q.options && q.options.length > 0;
  const OTHER = "__other__";
  const decision = hasOptions && choice !== OTHER ? choice : custom;
  const ready = decision.trim() !== "" && rationale.trim() !== "";
  const key = `decision:${q.id}`;
  const legendId = useId();

  return (
    <fieldset
      className="space-y-2 border border-line bg-surface p-2"
      data-testid={`decision-form-${q.id}`}
      aria-labelledby={legendId}
    >
      <legend id={legendId} className="px-1 text-sm font-semibold text-ink break-words">
        {q.question}
      </legend>
      {hasOptions ? (
        <div role="radiogroup" aria-label={`Decision for: ${q.question}`} className="space-y-1">
          {q.options!.map((o) => (
            <label key={o} className="flex items-start gap-2 text-sm text-ink-2">
              <input
                type="radio"
                name={`q-${q.id}`}
                value={o}
                checked={choice === o}
                onChange={() => setChoice(o)}
                disabled={!!disabledReason}
                className="mt-0.5"
              />
              <span className="break-words">{o}</span>
            </label>
          ))}
          <label className="flex items-start gap-2 text-sm text-ink-2">
            <input
              type="radio"
              name={`q-${q.id}`}
              value={OTHER}
              checked={choice === OTHER}
              onChange={() => setChoice(OTHER)}
              disabled={!!disabledReason}
              className="mt-0.5"
            />
            <span>Other (write your own decision)</span>
          </label>
        </div>
      ) : null}
      {(!hasOptions || choice === OTHER) && (
        <Field label="Decision">
          {(id) => (
            <input
              id={id}
              type="text"
              className={inputCls}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              disabled={!!disabledReason}
            />
          )}
        </Field>
      )}
      <Field label="Rationale (required, kept in the audit trail)">
        {(id) => (
          <textarea
            id={id}
            rows={2}
            className={inputCls}
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            disabled={!!disabledReason}
          />
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnPrimary}
          disabled={!!disabledReason || !ready || busy !== null}
          onClick={() =>
            void run(
              key,
              () =>
                packetRecordDecision({
                  packetId: packet.id,
                  questionId: q.id,
                  decision: decision.trim(),
                  rationale: rationale.trim(),
                  actor,
                }),
              "Decision recorded.",
            )
          }
        >
          {busy === key ? "Recording…" : "Record decision"}
        </button>
        <span className="text-xs text-ink-2" data-testid={`decision-hint-${q.id}`}>
          {disabledReason ??
            (ready
              ? `Will be recorded as ${actor}.`
              : "Choose or write a decision and a rationale.")}
        </span>
      </div>
    </fieldset>
  );
}

export function DecisionsSection(props: SectionProps) {
  const { packet } = props;
  const questions = packet.clinical_questions;
  const closed = !DECIDABLE_STATUSES.includes(packet.status);
  const disabledReason = closed
    ? `Decisions can no longer be recorded once a packet is ${STATUS_LABELS[packet.status]}.`
    : null;
  const open = questions.filter((q) => !isQuestionDecided(q));
  return (
    <SubSection
      id="decisions"
      title="1. Answer the clinical questions"
      intro="A clinician answers each question. The decision and rationale are written to the packet and to the append-only decision log."
    >
      {questions.length === 0 ? (
        <p className="text-sm text-ink-3">This packet has no clinical questions.</p>
      ) : open.length === 0 ? (
        <p className="text-sm text-success" data-testid="decisions-all-done">
          All {questions.length} clinical question{questions.length === 1 ? " is" : "s are"}{" "}
          decided.
        </p>
      ) : (
        <div className="space-y-3">
          {open.map((q) => (
            <QuestionForm key={q.id} q={q} disabledReason={disabledReason} {...props} />
          ))}
        </div>
      )}
    </SubSection>
  );
}
