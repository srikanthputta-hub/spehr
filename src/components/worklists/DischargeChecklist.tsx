/**
 * The checks a discharge needs. Each one is saved the moment it is ticked, with the name of the person and the server's
 * time, so two people can share the list and the chart keeps who confirmed what. Undo is beside each check, not in a
 * toast: this list sits in a dialog, and nothing outside an open dialog can be clicked.
 */
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useLiveRead } from "@/hooks/useWorklists";
import { useActiveStaff, type StaffRole } from "@/lib/facility-context";
import { formatDateTime } from "@/lib/format";
import { loadDischargeState, recordTask, type DischargeState } from "@/lib/worklist-data";
import {
  DISCHARGE_ITEMS,
  dischargeBlockers,
  dischargeChecks,
  type DischargeItemKey,
} from "@/lib/worklists";
import { LiveSection, namedResult } from "./parts";
import { toastError } from "./undo-toast";

export function ChecklistView({
  mrn,
  state,
  busy,
  onToggle,
}: {
  mrn: string;
  state: DischargeState;
  busy: string | null;
  onToggle: (key: DischargeItemKey, done: boolean, detail: string | null) => void;
}) {
  const [followUp, setFollowUp] = useState("");
  const checks = dischargeChecks(state.events, mrn, state.admissionTime);
  const criticals = state.criticals.length;
  const pending = state.pending.length;

  return (
    <fieldset className="min-w-0 space-y-2 text-sm">
      <legend className="mb-2 text-xs font-semibold text-foreground">
        Before discharge (all required)
      </legend>
      {criticals > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-critical/40 bg-critical-soft px-3 py-2 text-critical"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <span className="font-semibold">
              Discharge blocked: {criticals} critical {criticals === 1 ? "result" : "results"} not
              acknowledged.
            </span>{" "}
            {state.criticals.map((c) => namedResult(c.test_name, c.result_text)).join("; ")}.{" "}
            <Link
              to="/worklists"
              search={{ tab: "critical" }}
              className="whitespace-nowrap font-semibold underline"
            >
              Acknowledge with read-back
            </Link>
          </div>
        </div>
      )}
      {DISCHARGE_ITEMS.map((item) => {
        const done = checks[item.key];
        const isFollowUp = item.key === "follow_up";
        const isResults = item.key === "pending_results";
        const blocked =
          !done && ((isResults && criticals > 0) || (isFollowUp && followUp.trim() === ""));
        const inputId = `discharge-${item.key}`;
        return (
          <div key={item.key} className="rounded-md border border-border px-3 py-2">
            <div className="flex items-start gap-2">
              <input
                id={inputId}
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--teal)]"
                checked={!!done}
                disabled={busy !== null || blocked}
                onChange={(e) =>
                  onToggle(
                    item.key,
                    e.target.checked,
                    isFollowUp ? followUp : isResults ? `${pending} pending` : null,
                  )
                }
              />
              <div className="min-w-0 flex-1">
                <label htmlFor={inputId} className="font-medium text-foreground">
                  {item.label}
                  {isResults && ` (${pending} pending)`}
                </label>
                {done ? (
                  <div className="text-xs text-muted-foreground">
                    {done.actor}, {formatDateTime(done.created_at)}
                    {done.detail ? `: ${done.detail}` : ""}{" "}
                    <button
                      type="button"
                      className="font-semibold text-info underline disabled:opacity-50"
                      disabled={busy !== null}
                      aria-label={`Undo: ${item.label}`}
                      onClick={() => onToggle(item.key, false, null)}
                    >
                      Undo
                    </button>
                  </div>
                ) : (
                  <div className="text-xs text-muted-foreground">
                    {isResults && pending > 0 ? `${state.pending.join(", ")}. ` : ""}
                    {item.help}
                  </div>
                )}
                {isFollowUp && !done && (
                  <div className="mt-1.5 space-y-1.5">
                    <Input
                      aria-label="Follow-up: with whom and when"
                      value={followUp}
                      onChange={(e) => setFollowUp(e.target.value)}
                      placeholder={item.detail ?? undefined}
                      className="h-8"
                    />
                    {state.appointments.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        className="block text-left text-xs text-info underline"
                        onClick={() =>
                          setFollowUp(`${a.text}, ${formatDateTime(a.start_time)} (${a.status})`)
                        }
                      >
                        Use {a.text}, {formatDateTime(a.start_time)} ({a.status})
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}

export function DischargeChecklist({
  mrn,
  role,
  onReady,
}: {
  mrn: string;
  /** Whose name the checks are recorded under. */
  role: Extract<StaffRole, "RN" | "MD">;
  /** True while nothing stops the discharge. Pass a state setter. */
  onReady: (ready: boolean) => void;
}) {
  const staff = useActiveStaff(role);
  const [busy, setBusy] = useState<string | null>(null);
  const read = useLiveRead(`discharge:${mrn}`, () => loadDischargeState(mrn), [
    "critical_result_acks",
    "clinical_task_events",
    "lab_results",
    "lab_orders",
    "radiology_orders",
  ]);
  const s = read.data;
  const ready =
    !!s &&
    !read.error &&
    dischargeBlockers(dischargeChecks(s.events, mrn, s.admissionTime), s.criticals.length)
      .length === 0;
  useEffect(() => onReady(ready), [ready, onReady]);

  const toggle = async (key: DischargeItemKey, done: boolean, detail: string | null) => {
    const item = DISCHARGE_ITEMS.find((i) => i.key === key)!;
    setBusy(key);
    try {
      await recordTask({
        mrn,
        facility: s?.facility ?? null,
        category: "discharge",
        key,
        label: item.label,
        event: done ? "done" : "undone",
        detail,
        actor: { name: staff.name, role },
      });
      await read.refresh();
    } catch (e) {
      toastError("The check was not saved", e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <LiveSection read={read}>
      {(state) => (
        <ChecklistView
          mrn={mrn}
          state={state}
          busy={busy}
          onToggle={(k, d, t) => void toggle(k, d, t)}
        />
      )}
    </LiveSection>
  );
}
