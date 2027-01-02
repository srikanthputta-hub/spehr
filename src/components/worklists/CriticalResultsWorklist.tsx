import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { CheckCircle2 } from "lucide-react";
import { EmptyState } from "@/components/common/EmptyState";
import { ModalDialog } from "@/components/common/ModalDialog";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useLiveRead, useOpenCriticals } from "@/hooks/useWorklists";
import { formatDateTime } from "@/lib/format";
import {
  acknowledgeCritical,
  loadRecentAcks,
  undoAcknowledgement,
  type Actor,
} from "@/lib/worklist-data";
import {
  CRITICAL_ACK_MINUTES,
  criticalDueAt,
  isAdmitted,
  readBackProblem,
  type CriticalResult,
} from "@/lib/worklists";
import { cn } from "@/lib/utils";
import {
  DueBadge,
  LiveSection,
  namedResult,
  Panel,
  ROW_STRIPE,
  TABLE,
  TD,
  TH,
  THEAD,
  PatientMeta,
  PATIENT_NAME,
  PHONE_ONLY,
  WIDE_ONLY,
} from "./parts";
import { toastError, toastWithUndo } from "./undo-toast";

const ACTIONS = [
  "Physician notified by phone",
  "Physician at bedside",
  "New orders received",
  "Repeat sample sent",
  "Already being treated",
];

export function AcknowledgeDialog({
  result,
  actor,
  onClose,
  onDone,
}: {
  result: CriticalResult;
  actor: Actor;
  onClose: () => void;
  onDone: () => void | Promise<void>;
}) {
  const [readBack, setReadBack] = useState("");
  const [action, setAction] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const problem = readBackProblem(result, readBack);

  const submit = async () => {
    setTried(true);
    if (problem || !action.trim() || busy) return;
    setBusy(true);
    try {
      const id = await acknowledgeCritical(result, actor, readBack, action);
      toastWithUndo(
        "Critical result acknowledged",
        async () => {
          await undoAcknowledgement(id, result, actor);
          await onDone();
        },
        `${result.patient_name}: ${result.test_name}`,
      );
      onClose();
      void onDone();
    } catch (e) {
      toastError("The acknowledgement was not saved", e);
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title="Acknowledge with read-back"
      description={`${result.patient_name}, ${result.mrn}, room ${result.room ?? "—"}`}
      size="lg"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Acknowledge"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-md border border-critical/40 bg-critical-soft px-3 py-2">
          <div className="text-xs font-semibold text-critical">CRITICAL · {result.test_name}</div>
          <div className="text-base font-semibold text-foreground">{result.result_text}</div>
          <div className="text-xs text-muted-foreground">
            {result.reference_range ? `Reference ${result.reference_range} · ` : ""}
            Reported {formatDateTime(result.resulted_at)}
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ack-readback">Read-back</Label>
          <Textarea
            id="ack-readback"
            value={readBack}
            onChange={(e) => setReadBack(e.target.value)}
            rows={2}
            aria-invalid={tried && !!problem}
            aria-describedby="ack-readback-note"
            placeholder="Repeat the patient, test and value as you heard them"
          />
          <p
            id="ack-readback-note"
            className={cn("text-xs", tried && problem ? "text-critical" : "text-muted-foreground")}
          >
            {tried && problem
              ? problem
              : result.result_kind === "lab"
                ? "Must repeat the value."
                : "Must repeat the finding."}
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ack-action">Action taken</Label>
          <Input
            id="ack-action"
            value={action}
            onChange={(e) => setAction(e.target.value)}
            list="ack-actions"
            aria-invalid={tried && !action.trim()}
            placeholder="What was done, and who was told"
          />
          <datalist id="ack-actions">
            {ACTIONS.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
          {tried && !action.trim() && (
            <p className="text-xs text-critical">Enter the action taken.</p>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Recorded as {actor.name}
          {actor.name.includes(actor.role) ? "" : `, ${actor.role}`}, with the server's time.
        </p>
      </div>
    </ModalDialog>
  );
}

/** The test, then its value in bold. */
function ResultLine({ result }: { result: CriticalResult }) {
  const line = namedResult(result.test_name, result.result_text);
  const name = result.test_name ? result.test_name.length + 1 : 0;
  return (
    <>
      {line.slice(0, name)}
      <span className="font-semibold">{line.slice(name)}</span>
    </>
  );
}

export function CriticalTable({
  results,
  now,
  onAcknowledge,
}: {
  results: CriticalResult[];
  now: number;
  onAcknowledge: (r: CriticalResult) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className={TABLE}>
        <thead className={THEAD}>
          <tr>
            <th className={TH}>Time left</th>
            <th className={TH}>Patient</th>
            <th className={TH}>Result</th>
            <th className={cn(TH, WIDE_ONLY)}>Reported</th>
            <th className={cn(TH, WIDE_ONLY, "text-right")}>Action</th>
          </tr>
        </thead>
        <tbody>
          {results.map((r) => {
            const overdue = now > criticalDueAt(r);
            return (
              <tr
                key={`${r.result_kind}:${r.result_id}`}
                className={cn(
                  "border-b border-border last:border-0",
                  overdue && "bg-critical-soft",
                )}
              >
                <td className={cn(TD, ROW_STRIPE[overdue ? "critical" : "warning"])}>
                  <DueBadge dueAt={criticalDueAt(r)} now={now} />
                </td>
                <td className={TD}>
                  <Link to="/patient/$mrn" params={{ mrn: r.mrn }} className={PATIENT_NAME}>
                    {r.patient_name}
                  </Link>
                  <PatientMeta
                    parts={[r.mrn, `Room ${r.room ?? "—"}`, r.department ?? "No unit"]}
                  />
                </td>
                <td className={cn(TD, "max-w-md sm:min-w-[200px] max-sm:[overflow-wrap:anywhere]")}>
                  <StatusBadge
                    status="critical"
                    label={r.result_kind === "lab" ? "CRITICAL lab" : "CRITICAL imaging"}
                  />
                  <div className="mt-1">
                    <ResultLine result={r} />
                  </div>
                  {r.reference_range && (
                    <div className="text-xs text-muted-foreground">
                      Reference {r.reference_range}
                    </div>
                  )}
                  <div className={PHONE_ONLY}>
                    <div className="text-xs text-muted-foreground">
                      Reported {formatDateTime(r.resulted_at)}
                    </div>
                    <Button
                      className="mt-2 h-auto min-h-10 whitespace-normal py-1.5 leading-tight"
                      size="sm"
                      onClick={() => onAcknowledge(r)}
                    >
                      Acknowledge with read-back
                    </Button>
                  </div>
                </td>
                <td className={cn(TD, WIDE_ONLY, "whitespace-nowrap tabular-nums")}>
                  {formatDateTime(r.resulted_at)}
                </td>
                <td className={cn(TD, WIDE_ONLY, "text-right")}>
                  <Button size="sm" onClick={() => onAcknowledge(r)}>
                    Acknowledge with read-back
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** People type what they like here; on a phone a long word breaks instead of widening its column. */
const ACK_TD = cn(TD, "max-sm:[overflow-wrap:anywhere]");

export function CriticalResultsWorklist({
  facility,
  actor,
  now,
}: {
  facility: string;
  actor: Actor;
  now: number;
}) {
  const open = useOpenCriticals(facility);
  const acks = useLiveRead(`acks:${facility}`, () => loadRecentAcks(facility), [
    "critical_result_acks",
  ]);
  const [picked, setPicked] = useState<CriticalResult | null>(null);
  const refresh = async () => {
    await Promise.all([open.refresh(), acks.refresh()]);
  };

  return (
    <div className="space-y-4">
      <LiveSection read={open}>
        {(results) => {
          const admitted = results.filter((r) => isAdmitted(r.patient_status));
          const left = results.filter((r) => !isAdmitted(r.patient_status));
          return (
            <>
              <Panel
                title={`Admitted patients (${admitted.length})`}
                note={`Acknowledge within ${CRITICAL_ACK_MINUTES} minutes of the report`}
              >
                {admitted.length ? (
                  <CriticalTable results={admitted} now={now} onAcknowledge={setPicked} />
                ) : (
                  <EmptyState
                    icon={CheckCircle2}
                    className="border-0 py-8"
                    description={`Every critical result on patients admitted at ${facility} is acknowledged.`}
                  />
                )}
              </Panel>
              {left.length > 0 && (
                <div className="mt-4">
                  <Panel
                    title={`Discharged patients (${left.length})`}
                    note="Discharged before anyone acknowledged the result. Contact the patient or their physician."
                  >
                    <CriticalTable results={left} now={now} onAcknowledge={setPicked} />
                  </Panel>
                </div>
              )}
            </>
          );
        }}
      </LiveSection>

      <LiveSection read={acks}>
        {(rows) => (
          <Panel title="Recently acknowledged">
            {rows.length === 0 ? (
              <p className="px-4 py-3 text-[max(0.8125rem,11px)] text-muted-foreground">
                Nobody has acknowledged a critical result here yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className={TABLE}>
                  <thead className={THEAD}>
                    <tr>
                      <th className={TH}>Result</th>
                      <th className={cn(TH, WIDE_ONLY)}>Acknowledged by</th>
                      <th className={TH}>Read-back</th>
                      <th className={cn(TH, WIDE_ONLY)}>Action taken</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((a) => (
                      <tr key={a.id} className="border-b border-border last:border-0">
                        <td className={ACK_TD}>
                          {a.result_summary}
                          <div className="text-xs text-muted-foreground">{a.mrn}</div>
                          <div className={cn(PHONE_ONLY, "mt-1 text-xs")}>
                            Acknowledged by: {a.acknowledged_by}
                            <div className="tabular-nums text-muted-foreground">
                              {formatDateTime(a.acknowledged_at)}
                            </div>
                          </div>
                        </td>
                        <td className={cn(TD, WIDE_ONLY)}>
                          {a.acknowledged_by}
                          <div className="text-xs tabular-nums text-muted-foreground">
                            {formatDateTime(a.acknowledged_at)}
                          </div>
                        </td>
                        <td className={ACK_TD}>
                          {a.read_back_text}
                          <div className={cn(PHONE_ONLY, "mt-1 text-xs")}>
                            Action taken: {a.action_taken}
                          </div>
                        </td>
                        <td className={cn(TD, WIDE_ONLY)}>{a.action_taken}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}
      </LiveSection>

      {picked && (
        <AcknowledgeDialog
          result={picked}
          actor={actor}
          onClose={() => setPicked(null)}
          onDone={refresh}
        />
      )}
    </div>
  );
}
