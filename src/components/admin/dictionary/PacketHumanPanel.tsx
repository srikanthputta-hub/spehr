import { InlineError } from "@/components/common/InlineError";
import { readFailed } from "@/lib/read-error";
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useActiveStaff } from "@/lib/facility-context";
import { isValidVsacOid, type VsacExpansionResult } from "@/lib/value-set-registry";
import { finishInSpehr, type FinishStep } from "@/lib/vsac-finish";
import {
  PACKET_STATUSES,
  PACKET_TRANSITIONS,
  STATUS_LABELS,
  TRANSITION_BUTTON_LABELS,
  hasNoConsumerNote,
  hasSingleOperatorNote,
  isQuestionDecided,
  isTerminalStatus,
  listBindableDependencies,
  packetLinkBinding,
  packetLinkImport,
  packetRecordDecision,
  packetRecordVsacResult,
  packetTransition,
  transitionBlockers,
  type BindableDependency,
  type ClinicalQuestion,
  type PacketStatus,
  type VsacPacket,
} from "@/lib/vsac-packets";
import {
  diffCodeSets,
  fetchVsacExpansion,
  findValueSetByOid,
  importVsacExpansion,
  type ExistingValueSet,
} from "@/lib/vsac-import";
import {
  btnDanger,
  btnNeutral,
  btnPrimary,
  inputCls,
} from "@/components/admin/dictionary/packet-ui";

/**
 * "Your decisions (human only)".
 *
 * Everything that records a clinical decision, moves status, records the VSAC
 * result, imports or binds lives here, and nowhere else. There is deliberately
 * no control that sets `status` directly: moves go through `packet_transition`,
 * and only to targets the state machine allows from the current status. There is
 * also no "publish in VSAC" control. Publishing and steward approval happen in
 * VSAC, by a person; the buttons here only RECORD that it happened.
 *
 * Identity: `actor` is the device-wide Admin staff name. It is a claimed
 * identity, not an authenticated one.
 */

type Feedback = { kind: "ok" | "error"; text: string } | null;

function SubSection({
  id,
  title,
  intro,
  children,
}: {
  id: string;
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  const hid = useId();
  return (
    <section
      aria-labelledby={hid}
      data-testid={`human-${id}`}
      className="space-y-2 border-t border-slate-200 pt-4 first:border-t-0 first:pt-0"
    >
      <h4 id={hid} className="text-sm font-semibold text-slate-900">
        {title}
      </h4>
      {intro ? <div className="text-xs text-slate-600">{intro}</div> : null}
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-semibold text-slate-700">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

// ---------------------------------------------------------------------------

/** The name the vs agent's records are filed under (a claimed identity, like the staff names). */
export const VS_AGENT_ACTOR = "vs agent (Claude)";

export function PacketHumanPanel({
  packet,
  onPacket,
}: {
  packet: VsacPacket;
  onPacket: (next: VsacPacket) => void;
}) {
  const admin = useActiveStaff("Admin");
  // Who the records are filed under. The vs agent (the owner's VSAC agent) may record the VSAC steps itself and files
  // them under its own name, so the audit trail says who did it. Clinical decisions stay with a person.
  const [recordAs, setRecordAs] = useState<"person" | "agent">("person");
  const actor = recordAs === "agent" ? VS_AGENT_ACTOR : admin.name;
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const run = useCallback(
    async (key: string, fn: () => Promise<VsacPacket>, okText: string): Promise<boolean> => {
      setBusy(key);
      setFeedback(null);
      try {
        const next = await fn();
        onPacket(next);
        setFeedback({ kind: "ok", text: okText });
        toast.success(okText);
        return true;
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        setFeedback({ kind: "error", text });
        return false;
      } finally {
        setBusy(null);
      }
    },
    [onPacket],
  );

  return (
    <section
      aria-labelledby="human-panel-heading"
      data-testid="human-panel"
      data-human-only="true"
      className="space-y-5 rounded-xl border-2 border-amber-300 bg-amber-50/40 p-4 md:p-5"
    >
      <div>
        <h3 id="human-panel-heading" className="text-base font-semibold text-slate-900">
          Decisions and records
        </h3>
        <p className="mt-1 text-sm text-amber-900" data-testid="human-panel-warning">
          <strong>Clinical decisions (section 1) are for a person.</strong> The authoring-only
          Claude in Chrome agent must not use this panel. The vs agent may record the VSAC steps
          (sections 2 to 5: status, VSAC result, import, binding); choose &quot;vs agent&quot; below
          so each record says who made it.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-700">
          <label className="flex items-center gap-1.5">
            <input
              type="radio"
              name="record-as"
              checked={recordAs === "person"}
              onChange={() => setRecordAs("person")}
              data-testid="record-as-person"
            />
            Record as {admin.name}
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="radio"
              name="record-as"
              checked={recordAs === "agent"}
              onChange={() => setRecordAs("agent")}
              data-testid="record-as-agent"
            />
            Record as {VS_AGENT_ACTOR}
          </label>
        </div>
        <p className="mt-1 text-xs text-slate-600" data-testid="human-actor">
          Recording as <strong>{actor}</strong>. This app has no sign-in, so the name is a claimed
          identity, not a verified one. Publishing and steward approval happen in VSAC; nothing here
          publishes anything, it only records what VSAC shows.
        </p>
      </div>

      {feedback && (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          data-testid="human-feedback"
          data-kind={feedback.kind}
          className={`rounded-md border p-2 text-sm ${
            feedback.kind === "error"
              ? "border-red-300 bg-red-50 text-red-800"
              : "border-emerald-300 bg-emerald-50 text-emerald-800"
          }`}
        >
          {feedback.text}
        </div>
      )}

      <fieldset
        disabled={recordAs === "agent"}
        className="min-w-0 border-0 p-0"
        data-testid="decisions-fieldset"
      >
        {recordAs === "agent" && (
          <p className="mb-2 text-xs font-semibold text-amber-900" data-testid="decisions-locked">
            Clinical decisions are for a person: switch to {admin.name} to record them.
          </p>
        )}
        <DecisionsSection packet={packet} actor={admin.name} busy={busy} run={run} />
      </fieldset>
      <FinishSection packet={packet} actor={actor} onPacket={onPacket} />
      <details
        className="rounded-md border border-slate-300 bg-white/60 p-3"
        data-testid="step-by-step"
      >
        <summary className="cursor-pointer text-sm font-semibold text-slate-800">
          Step by step (each move on its own)
        </summary>
        <div className="mt-3 space-y-5">
          <StatusSection packet={packet} actor={actor} busy={busy} run={run} />
          <VsacResultSection packet={packet} actor={actor} busy={busy} run={run} />
          <ImportSection packet={packet} actor={actor} busy={busy} run={run} />
          <BindingSection packet={packet} actor={actor} busy={busy} run={run} />
        </div>
      </details>
    </section>
  );
}

type SectionProps = {
  packet: VsacPacket;
  actor: string;
  busy: string | null;
  run: (key: string, fn: () => Promise<VsacPacket>, okText: string) => Promise<boolean>;
};

// ---------------------------------------------------------------------------
// Clinical decisions
// ---------------------------------------------------------------------------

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
      className="space-y-2 rounded-md border border-slate-200 bg-white p-3"
      data-testid={`decision-form-${q.id}`}
      aria-labelledby={legendId}
    >
      <legend id={legendId} className="px-1 text-sm font-semibold text-slate-900 break-words">
        {q.question}
      </legend>
      {hasOptions ? (
        <div role="radiogroup" aria-label={`Decision for: ${q.question}`} className="space-y-1">
          {q.options!.map((o) => (
            <label key={o} className="flex items-start gap-2 text-sm text-slate-800">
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
          <label className="flex items-start gap-2 text-sm text-slate-800">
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
        <span className="text-xs text-slate-600" data-testid={`decision-hint-${q.id}`}>
          {disabledReason ??
            (ready
              ? `Will be recorded as ${actor}.`
              : "Choose or write a decision and a rationale.")}
        </span>
      </div>
    </fieldset>
  );
}

function DecisionsSection(props: SectionProps) {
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
        <p className="text-sm text-slate-500 italic">This packet has no clinical questions.</p>
      ) : open.length === 0 ? (
        <p className="text-sm text-emerald-800" data-testid="decisions-all-done">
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

// ---------------------------------------------------------------------------
// Finish in SPEHR: one action after the value set is published in VSAC
// ---------------------------------------------------------------------------

const FINISH_LABELS: Record<FinishStep, string> = {
  submitted: "Recorded: submitted for steward review",
  result: "Recorded the VSAC result",
  published: "Recorded: published in VSAC",
  "imported-draft": "Imported from VSAC as a draft",
  linked: "Linked the import to this packet",
  "marked-imported": "Marked imported",
  "library-published": "Published in the Value Set Library",
  "use-linked": "Wired its use (what the consumer does with it)",
  bound: "Bound the consumers that were waiting",
  "marked-bound": "Marked bound: it is in use",
};

function FinishSection({
  packet,
  actor,
  onPacket,
}: {
  packet: VsacPacket;
  actor: string;
  onPacket: (next: VsacPacket) => void;
}) {
  const [oid, setOid] = useState(packet.vsac_oid ?? "");
  const [version, setVersion] = useState(packet.vsac_version ?? "");
  const [steward, setSteward] = useState(packet.vsac_steward ?? "");
  const [author, setAuthor] = useState(packet.authored_by ?? "");
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<FinishStep[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setOid(packet.vsac_oid ?? "");
    setVersion(packet.vsac_version ?? "");
  }, [packet.vsac_oid, packet.vsac_version]);

  const eligible = ["authoring_in_vsac", "submitted_for_steward", "published", "imported"].includes(
    packet.status,
  );
  if (packet.status === "bound") {
    return (
      <p className="text-sm text-emerald-800" data-testid="finish-done">
        Finished: this value set is imported, published in the library and bound to its consumers.
      </p>
    );
  }
  if (!eligible) return null;

  const go = async () => {
    setRunning(true);
    setError(null);
    setDone([]);
    try {
      const final = await finishInSpehr({
        packet,
        oid,
        version,
        steward,
        author,
        actor,
        onProgress: (step, next) => {
          setDone((d) => [...d, step]);
          onPacket(next);
        },
      });
      onPacket(final);
      toast.success("Finished: the value set is imported, published and bound.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <SubSection
      id="finish"
      title="Finish in SPEHR"
      intro="After the value set is published in VSAC: enter the OID VSAC assigned and click once. SPEHR records the result, imports it by OID, publishes it in the Value Set Library and binds the consumers that were waiting for it. If a step fails, fix the cause and click again: it resumes where it stopped."
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="OID from VSAC">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              value={oid}
              onChange={(e) => setOid(e.target.value)}
              placeholder="2.16.840.1.113762.1.4.1300.53"
              data-testid="finish-oid"
            />
          )}
        </Field>
        <Field label="Version (optional)">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              data-testid="finish-version"
            />
          )}
        </Field>
        <Field label="VSAC steward (optional; blank is recorded as VSAC)">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              value={steward}
              onChange={(e) => setSteward(e.target.value)}
            />
          )}
        </Field>
        <Field label="VSAC author (optional; blank is recorded as you)">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
            />
          )}
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnPrimary}
          disabled={running || oid.trim() === ""}
          onClick={() => void go()}
          data-testid="finish-go"
        >
          {running ? "Finishing…" : "Finish: import, publish and bind"}
        </button>
        <span className="text-xs text-slate-600">Recording as {actor}.</span>
      </div>
      {done.length > 0 && (
        <ol
          className="list-decimal space-y-0.5 pl-5 text-xs text-emerald-800"
          data-testid="finish-steps"
        >
          {done.map((d) => (
            <li key={d}>{FINISH_LABELS[d]}</li>
          ))}
        </ol>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700" data-testid="finish-error">
          {error}
        </p>
      )}
    </SubSection>
  );
}

// ---------------------------------------------------------------------------
// Status moves
// ---------------------------------------------------------------------------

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

function StatusSection({ packet, actor, busy, run }: SectionProps) {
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
          className={`min-w-[12rem] flex-1 text-xs ${blockers.length > 0 ? "text-slate-600" : "text-slate-700"}`}
        >
          {reason}
        </span>
        {confirming === to && (
          <div
            role="alertdialog"
            aria-label="Confirm"
            data-testid={`confirm-${to}`}
            className="basis-full rounded-md border border-amber-400 bg-amber-50 p-2 text-xs text-amber-900"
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
            <span
              data-testid="single-operator-tag"
              className="ml-2 rounded-full border border-amber-400 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900"
            >
              Single operator (test phase)
            </span>
          )}
          . Moves follow a fixed order and the database checks every one again. A move that is not
          allowed, or whose requirements are not met, is disabled and says why.
        </>
      }
    >
      {isTerminalStatus(packet.status) ? (
        <p className="text-sm text-slate-700" data-testid="status-terminal">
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
          <details open className="text-xs text-slate-600">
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

// ---------------------------------------------------------------------------
// VSAC result
// ---------------------------------------------------------------------------

function VsacResultSection({ packet, actor, busy, run }: SectionProps) {
  const [oid, setOid] = useState(packet.vsac_oid ?? "");
  const [version, setVersion] = useState(packet.vsac_version ?? "");
  const [steward, setSteward] = useState(packet.vsac_steward ?? "");
  const [author, setAuthor] = useState(packet.authored_by ?? "");
  useEffect(() => {
    setOid(packet.vsac_oid ?? "");
    setVersion(packet.vsac_version ?? "");
    setSteward(packet.vsac_steward ?? "");
    setAuthor(packet.authored_by ?? "");
  }, [packet.vsac_oid, packet.vsac_version, packet.vsac_steward, packet.authored_by]);

  const editable =
    packet.status === "authoring_in_vsac" || packet.status === "submitted_for_steward";
  const oidOk = isValidVsacOid(oid.trim());
  const same =
    steward.trim() !== "" && steward.trim().toLowerCase() === author.trim().toLowerCase();
  const reason = !editable
    ? `The VSAC result can only be recorded while the packet is Authoring in VSAC or Submitted for steward (it is ${STATUS_LABELS[packet.status]}).`
    : oid.trim() === ""
      ? "Enter the OID that VSAC assigned."
      : !oidOk
        ? "That is not a valid OID. Expected dot-separated numbers, for example 2.16.840.1.113762.1.4.1200.1."
        : null;
  const key = "vsac-result";

  return (
    <SubSection
      id="vsac-result"
      title="3. Record the VSAC result"
      intro="Copy these from the VSAC Authoring Tool after VSAC assigns them. Author and steward must be different people for the packet to be marked published."
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="VSAC OID">
          {(id) => (
            <input
              id={id}
              type="text"
              className={`${inputCls} font-mono`}
              value={oid}
              onChange={(e) => setOid(e.target.value)}
              disabled={!editable}
              autoComplete="off"
            />
          )}
        </Field>
        <Field label="VSAC version">
          {(id) => (
            <input
              id={id}
              type="text"
              className={inputCls}
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              disabled={!editable}
            />
          )}
        </Field>
        <Field label="VSAC steward (who approved and published it in VSAC)">
          {(id) => (
            <input
              id={id}
              type="text"
              className={inputCls}
              value={steward}
              onChange={(e) => setSteward(e.target.value)}
              disabled={!editable}
            />
          )}
        </Field>
        <Field label="Authored by (who authored it in VSAC)">
          {(id) => (
            <div className="flex gap-2">
              <input
                id={id}
                type="text"
                className={inputCls}
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                disabled={!editable}
              />
              <button
                type="button"
                className={btnNeutral}
                disabled={!editable}
                onClick={() => setAuthor(actor)}
              >
                Use {actor}
              </button>
            </div>
          )}
        </Field>
      </div>
      {same && (
        <p
          role="alert"
          className="text-xs font-semibold text-red-700"
          data-testid="same-person-warning"
        >
          Author and steward are the same name. VSAC requires a different person to approve, so the
          packet cannot be marked published until they differ, unless a single operator does both in
          the test phase: then put a note starting &quot;single operator:&quot; in the status note.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnPrimary}
          disabled={!!reason || busy !== null}
          onClick={() =>
            void run(
              key,
              () =>
                packetRecordVsacResult({
                  packetId: packet.id,
                  oid,
                  version,
                  steward,
                  author,
                  actor,
                }),
              "VSAC result recorded.",
            )
          }
        >
          {busy === key ? "Saving…" : "Record VSAC result"}
        </button>
        <span className="text-xs text-slate-600" data-testid="vsac-result-hint">
          {reason ?? `Will be recorded as ${actor}.`}
        </span>
      </div>
    </SubSection>
  );
}

// ---------------------------------------------------------------------------
// Import by OID
// ---------------------------------------------------------------------------

function ImportSection({ packet, actor, busy, run }: SectionProps) {
  const [expansion, setExpansion] = useState<VsacExpansionResult | null>(null);
  const [existing, setExisting] = useState<ExistingValueSet | null>(null);
  const [fetching, setFetching] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when the value set was created but linking it to the packet failed, so retry never re-imports.
  const [pendingLink, setPendingLink] = useState<{ id: string; name: string } | null>(null);

  // A different OID means a different expansion.
  useEffect(() => {
    setExpansion(null);
    setExisting(null);
    setError(null);
    setPendingLink(null);
  }, [packet.vsac_oid]);

  const eligible =
    packet.status === "published" && !!packet.vsac_oid && !packet.custom_value_set_id;
  const reason = packet.custom_value_set_id
    ? "A value set is already linked to this packet."
    : packet.status !== "published"
      ? `Import is available once the packet is Published (it is ${STATUS_LABELS[packet.status]}).`
      : !packet.vsac_oid
        ? "Record the VSAC OID first (section 3)."
        : null;

  const diff = useMemo(
    () => (expansion ? diffCodeSets(packet.codes, expansion.codes) : null),
    [expansion, packet.codes],
  );

  const doFetch = async () => {
    if (!packet.vsac_oid) return;
    setFetching(true);
    setError(null);
    setExpansion(null);
    setExisting(null);
    try {
      const [exp, dup] = await Promise.all([
        fetchVsacExpansion(packet.vsac_oid),
        findValueSetByOid(packet.vsac_oid),
      ]);
      setExpansion(exp);
      setExisting(dup);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setFetching(false);
    }
  };

  const link = (id: string, name: string) =>
    run(
      "link-import",
      () => packetLinkImport({ packetId: packet.id, valueSetId: id, actor }),
      `Linked value set “${name}” to this packet.`,
    ).then((ok) => {
      if (ok) setPendingLink(null);
      else setPendingLink({ id, name });
    });

  const doImport = async () => {
    if (!expansion) return;
    setImporting(true);
    setError(null);
    try {
      const created = await importVsacExpansion(
        expansion,
        expansion.title || expansion.name || packet.title,
      );
      toast.success(`Imported “${created.name}” (${created.codeCount} codes) as a draft.`);
      await link(created.id, created.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  };

  return (
    <SubSection
      id="import"
      title="4. Import by OID"
      intro="Reads the published value set from VSAC (read-only), checks it against this packet, and imports it into the Value Set Library as a draft. Importing does not bind it to any consumer."
    >
      {packet.custom_value_set_id && (
        <p className="text-sm text-emerald-800" data-testid="import-linked">
          Linked value set id:{" "}
          <span className="font-mono break-all">{packet.custom_value_set_id}</span>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnNeutral}
          disabled={!eligible || fetching || busy !== null}
          onClick={() => void doFetch()}
        >
          {fetching ? "Fetching from VSAC…" : "Fetch from VSAC by OID (read-only)"}
        </button>
        <span className="text-xs text-slate-600" data-testid="import-hint">
          {reason ?? (packet.vsac_oid ? `OID ${packet.vsac_oid}` : "")}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700" data-testid="import-error">
          {error}
        </p>
      )}
      {expansion && diff && (
        <div
          className="space-y-2 rounded-md border border-slate-200 bg-white p-3 text-sm"
          data-testid="import-preview"
        >
          <p className="break-words">
            <strong>{expansion.title || expansion.name || expansion.oid}</strong>
            {expansion.publisher ? ` · publisher ${expansion.publisher}` : ""} ·{" "}
            {expansion.codes.length} code{expansion.codes.length === 1 ? "" : "s"} in VSAC ·{" "}
            {packet.codes.length} in this packet
          </p>
          {diff.onlyInPacket.length === 0 && diff.onlyInVsac.length === 0 ? (
            <p className="text-emerald-800" data-testid="import-diff-match">
              The codes in VSAC match the packet exactly ({diff.shared} shared).
            </p>
          ) : (
            <div className="space-y-1 text-amber-900" data-testid="import-diff-mismatch">
              <p className="font-semibold">
                The VSAC expansion and this packet differ. Review before importing.
              </p>
              {diff.onlyInPacket.length > 0 && (
                <p className="break-words">
                  In the packet but not in VSAC ({diff.onlyInPacket.length}):{" "}
                  <span className="font-mono">{diff.onlyInPacket.join(", ")}</span>
                </p>
              )}
              {diff.onlyInVsac.length > 0 && (
                <p className="break-words">
                  In VSAC but not in the packet ({diff.onlyInVsac.length}):{" "}
                  <span className="font-mono">{diff.onlyInVsac.join(", ")}</span>
                </p>
              )}
            </div>
          )}
          {existing ? (
            <div className="space-y-1" data-testid="import-existing">
              <p className="text-slate-800">
                A value set already exists for this OID: <strong>{existing.name}</strong> (
                {existing.status}
                ). To avoid a duplicate, link that one.
              </p>
              <button
                type="button"
                className={btnPrimary}
                disabled={busy !== null}
                onClick={() => void link(existing.id, existing.name)}
              >
                Link the existing value set to this packet
              </button>
            </div>
          ) : (
            <button
              type="button"
              className={btnPrimary}
              disabled={importing || busy !== null || !eligible}
              onClick={() => void doImport()}
            >
              {importing ? "Importing…" : "Import as draft and link to this packet"}
            </button>
          )}
        </div>
      )}
      {pendingLink && (
        <div
          role="alert"
          className="space-y-1 rounded-md border border-amber-300 bg-white p-3 text-sm text-amber-900"
        >
          <p>
            The value set “{pendingLink.name}” exists in the Value Set Library but could not be
            linked to this packet. Retry the link; do not import again.
          </p>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy !== null}
            onClick={() => void link(pendingLink.id, pendingLink.name)}
          >
            Retry linking “{pendingLink.name}”
          </button>
        </div>
      )}
    </SubSection>
  );
}

// ---------------------------------------------------------------------------
// Binding
// ---------------------------------------------------------------------------

function BindingSection({ packet, actor, busy, run }: SectionProps) {
  const [deps, setDeps] = useState<BindableDependency[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [noConsumer, setNoConsumer] = useState("no consumer: ");

  const relevant = packet.status === "imported" || packet.status === "bound";
  useEffect(() => {
    if (!relevant) return;
    let cancelled = false;
    setLoadError(null);
    listBindableDependencies(packet)
      .then((d) => {
        if (!cancelled) setDeps(d);
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relevant, packet.id, packet.updated_at, attempt]);

  const editable = packet.status === "imported";
  const reason = editable
    ? null
    : packet.status === "bound"
      ? "This packet is already Bound."
      : `Binding is available once the packet is Imported (it is ${STATUS_LABELS[packet.status]}).`;
  const noConsumerOk = /^\s*no consumer:\s*\S+/i.test(noConsumer);
  const key = "link-binding";

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <SubSection
      id="binding"
      title="5. Bind it to the consumer that was waiting"
      intro="Pick the dependency rows that should now use this value set, or record that nothing consumes it. The binding is written by the database function, not by this page. Afterwards, use “Mark Bound” in section 2."
    >
      {reason && (
        <p className="text-xs text-slate-600" data-testid="binding-hint">
          {reason}
        </p>
      )}
      {relevant && loadError && (
        <InlineError
          message={readFailed("The dependencies", loadError)}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      )}
      {relevant && !loadError && deps === null && (
        <p role="status" className="text-sm text-slate-500">
          Loading dependencies…
        </p>
      )}
      {relevant && deps && (
        <>
          {packet.consumer_ref.dependency_names &&
            packet.consumer_ref.dependency_names.length > 0 && (
              <p className="text-xs text-slate-600">
                This packet names:{" "}
                <span className="break-words">
                  {packet.consumer_ref.dependency_names.join("; ")}
                </span>
              </p>
            )}
          {deps.length === 0 ? (
            <p className="text-sm text-slate-500 italic" data-testid="binding-none">
              No dependency rows to choose from.
            </p>
          ) : (
            <fieldset className="space-y-1" disabled={!editable} data-testid="binding-list">
              <legend className="text-xs font-semibold text-slate-700">Dependencies</legend>
              {deps.map((d) => {
                const already = packet.bound_dependency_ids.includes(d.id);
                const pointsHere =
                  !!packet.custom_value_set_id && d.value_set_id === packet.custom_value_set_id;
                return (
                  <label
                    key={d.id}
                    data-testid={`dep-${d.id}`}
                    className="flex items-start gap-2 rounded-md border border-slate-200 bg-white p-2 text-sm"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={selected.has(d.id) || already}
                      disabled={!editable || already}
                      onChange={() => toggle(d.id)}
                    />
                    <span className="break-words">
                      <strong>{d.consumer}</strong> / {d.purpose}
                      {d.lookup_mode ? ` (${d.lookup_mode})` : ""}: needs “{d.value_set_name}”
                      {d.named_by_packet ? " (named by this packet)" : ""}
                      <span className="block text-xs text-slate-600">
                        {already
                          ? pointsHere
                            ? "Bound by this packet. Its value set is this import."
                            : "Bound by this packet, but the dependency does not point at this import yet. Check with the engineer."
                          : d.value_set_id
                            ? `Currently points at value set ${d.value_set_id}.`
                            : "Not bound to any value set."}
                      </span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={btnPrimary}
              disabled={!editable || selected.size === 0 || busy !== null}
              onClick={() =>
                void run(
                  key,
                  () =>
                    packetLinkBinding({
                      packetId: packet.id,
                      dependencyIds: [...selected],
                      actor,
                    }),
                  `Bound ${selected.size} dependenc${selected.size === 1 ? "y" : "ies"}.`,
                ).then((ok) => {
                  if (ok) setSelected(new Set());
                })
              }
            >
              {busy === key ? "Saving…" : "Bind selected dependencies"}
            </button>
            <span className="text-xs text-slate-600">
              {selected.size === 0 ? "Tick at least one dependency." : `${selected.size} selected.`}
            </span>
          </div>
          <div className="space-y-1 border-t border-dashed border-slate-300 pt-2">
            <Field label='Or record that nothing consumes it (must start with "no consumer:")'>
              {(id) => (
                <input
                  id={id}
                  type="text"
                  className={inputCls}
                  value={noConsumer}
                  onChange={(e) => setNoConsumer(e.target.value)}
                  disabled={!editable}
                />
              )}
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={btnNeutral}
                disabled={!editable || !noConsumerOk || busy !== null}
                onClick={() =>
                  void run(
                    "no-consumer",
                    () =>
                      packetLinkBinding({
                        packetId: packet.id,
                        dependencyIds: [],
                        actor,
                        note: noConsumer.trim(),
                      }),
                    "Recorded: no consumer.",
                  )
                }
              >
                Record “no consumer” note
              </button>
              <span className="text-xs text-slate-600" data-testid="no-consumer-hint">
                {noConsumerOk
                  ? "Ready."
                  : 'Write the reason after "no consumer:", for example "no consumer: lab set with no rule yet".'}
              </span>
            </div>
          </div>
        </>
      )}
    </SubSection>
  );
}
