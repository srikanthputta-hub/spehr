import { useCallback, useState } from "react";
import { toast } from "sonner";
import { useActiveStaff } from "@/lib/facility-context";
import type { VsacPacket } from "@/lib/vsac-packets";
import { headCls } from "./packet-parts";
import { BindingSection } from "./packet-steps/BindingSection";
import { DecisionsSection } from "./packet-steps/DecisionsSection";
import { FinishSection } from "./packet-steps/FinishSection";
import { ImportSection } from "./packet-steps/ImportSection";
import { StatusSection } from "./packet-steps/StatusSection";
import { VsacResultSection } from "./packet-steps/VsacResultSection";

type Feedback = { kind: "ok" | "error"; text: string } | null;

/** The name the vs agent's records are filed under (a claimed identity, like the staff names). */
export const VS_AGENT_ACTOR = "vs agent (Claude)";

/**
 * Decisions and records: everything that records a clinical decision, moves status, records the VSAC
 * result, imports or binds lives here, and nowhere else. There is deliberately
 * no control that sets `status` directly: moves go through `packet_transition`,
 * and only to targets the state machine allows from the current status. There is
 * also no "publish in VSAC" control. Publishing and steward approval happen in
 * VSAC, by a person; the buttons here only RECORD that it happened.
 *
 * Identity: `actor` is the device-wide Admin staff name. It is a claimed
 * identity, not an authenticated one.
 */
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
      className="border-b border-line bg-surface"
    >
      <h3 id="human-panel-heading" className={headCls}>
        Decisions and records
      </h3>
      <div className="px-3 py-2">
        <p className="max-w-4xl text-sm text-ink" data-testid="human-panel-warning">
          <strong>Clinical decisions (section 1) are for a person.</strong> The authoring-only
          Claude in Chrome agent must not use this panel. The vs agent may record the VSAC steps
          (sections 2 to 5: status, VSAC result, import, binding); choose &quot;vs agent&quot; below
          so each record says who made it.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-ink-2">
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
        <p className="mt-1 text-xs text-ink-2" data-testid="human-actor">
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
          className={`mx-3 mb-2 border-l-2 p-2 text-sm text-ink ${
            feedback.kind === "error"
              ? "border-critical bg-critical-soft"
              : "border-success bg-success-soft"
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
          <p className="px-3 pb-2 text-xs font-semibold text-ink" data-testid="decisions-locked">
            Clinical decisions are for a person: switch to {admin.name} to record them.
          </p>
        )}
        <DecisionsSection packet={packet} actor={admin.name} busy={busy} run={run} />
      </fieldset>
      <FinishSection packet={packet} actor={actor} onPacket={onPacket} />
      <details className="border-t border-line-strong" data-testid="step-by-step">
        <summary className="cursor-pointer px-3 py-1.5 text-sm font-semibold text-ink">
          Step by step (each move on its own)
        </summary>
        <div>
          <StatusSection packet={packet} actor={actor} busy={busy} run={run} />
          <VsacResultSection packet={packet} actor={actor} busy={busy} run={run} />
          <ImportSection packet={packet} actor={actor} busy={busy} run={run} />
          <BindingSection packet={packet} actor={actor} busy={busy} run={run} />
        </div>
      </details>
    </section>
  );
}
