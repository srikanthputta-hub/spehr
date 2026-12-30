import { useState } from "react";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useLiveRead, type LiveRead } from "@/hooks/useWorklists";
import { formatCellTime, formatDateTime } from "@/lib/format";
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
  Due,
  ListBar,
  ListTitle,
  LiveSection,
  Nothing,
  PatientLink,
  TD,
  TH,
  WorkTable,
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
      description={[
        result.patient_name,
        result.mrn,
        `room ${result.room ?? "—"}`,
        result.department,
      ]
        .filter(Boolean)
        .join(", ")}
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
        <div className="border-l-[3px] border-l-critical bg-critical-soft px-3 py-1.5">
          <div className="text-xs font-semibold text-critical">Critical: {result.test_name}</div>
          <div className="text-lg font-semibold text-ink">{result.result_text}</div>
          <div className="text-xs text-ink-2">
            {result.reference_range ? `Reference ${result.reference_range} · ` : ""}
            Reported {formatDateTime(result.resulted_at)}
          </div>
        </div>
        <div className="space-y-1.5">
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
            className={cn("text-xs", tried && problem ? "text-critical" : "text-ink-3")}
          >
            {tried && problem
              ? problem
              : result.result_kind === "lab"
                ? "Must repeat the value."
                : "Must repeat the finding."}
          </p>
        </div>
        <div className="space-y-1.5">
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
        <p className="text-xs text-ink-3">
          Recorded as {actor.name} ({actor.role}) with the server's time.
        </p>
      </div>
    </ModalDialog>
  );
}

/** Left out on a phone, where the time, the patient and the value must fit; the dialog has them all. */
const WIDE = "hidden sm:table-cell";

export function CriticalTable({
  label = "Critical results",
  results,
  now,
  onAcknowledge,
}: {
  label?: string;
  results: CriticalResult[];
  now: number;
  onAcknowledge: (r: CriticalResult) => void;
}) {
  return (
    <WorkTable
      label={label}
      minWidth="sm:min-w-[960px]"
      head={
        <>
          <th className={TH}>Acknowledge by</th>
          <th className={cn(TH, WIDE)}>Bed</th>
          <th className={TH}>Patient</th>
          <th className={cn(TH, WIDE)}>Unit</th>
          <th className={cn(TH, WIDE)}>Test</th>
          <th className={TH}>Critical result</th>
          <th className={cn(TH, WIDE)}>Reference</th>
          <th className={cn(TH, WIDE)}>Reported</th>
          <th className={TH}>
            <span className="sr-only">Action</span>
          </th>
        </>
      }
    >
      {results.map((r) => (
        <tr key={`${r.result_kind}:${r.result_id}`}>
          <td
            className={cn(
              TD,
              now > criticalDueAt(r) && "border-l-[3px] border-l-critical pl-[5px]",
            )}
          >
            <Due at={criticalDueAt(r)} now={now} />
          </td>
          <td className={cn(TD, WIDE, "whitespace-nowrap font-semibold")}>{r.room ?? "—"}</td>
          <td className={cn(TD, "sm:whitespace-nowrap")}>
            <PatientLink mrn={r.mrn} name={r.patient_name} />
          </td>
          <td className={cn(TD, WIDE)}>{r.department ?? "—"}</td>
          <td className={cn(TD, WIDE)}>{r.test_name}</td>
          <td className={cn(TD, "font-bold text-critical")}>
            <span className="sm:hidden">{r.test_name} </span>
            {r.result_text}
            {r.result_kind === "lab" && " (critical)"}
          </td>
          <td className={cn(TD, WIDE, "text-ink-2")}>{r.reference_range ?? "—"}</td>
          <td className={cn(TD, WIDE, "whitespace-nowrap")}>
            {formatCellTime(r.resulted_at, now)}
          </td>
          <td className={cn(TD, "text-right")}>
            <Button
              size="sm"
              className="h-auto min-h-7 whitespace-normal"
              onClick={() => onAcknowledge(r)}
            >
              Acknowledge with read-back
            </Button>
          </td>
        </tr>
      ))}
    </WorkTable>
  );
}

export function CriticalResultsWorklist({
  facility,
  open,
  actor,
  now,
}: {
  facility: string;
  /** The open critical results, read by the page, which also counts them. */
  open: LiveRead<CriticalResult[]>;
  actor: Actor;
  now: number;
}) {
  const acks = useLiveRead(`acks:${facility}`, () => loadRecentAcks(facility), [
    "critical_result_acks",
  ]);
  const [picked, setPicked] = useState<CriticalResult | null>(null);
  const refresh = async () => {
    await Promise.all([open.refresh(), acks.refresh()]);
  };

  return (
    <>
      <LiveSection read={open}>
        {(results) => {
          const admitted = results.filter((r) => isAdmitted(r.patient_status));
          const left = results.filter((r) => !isAdmitted(r.patient_status));
          return (
            <>
              {admitted.length ? (
                <CriticalTable results={admitted} now={now} onAcknowledge={setPicked} />
              ) : (
                <Nothing>
                  Every critical result on patients admitted at {facility} is acknowledged.
                </Nothing>
              )}
              {left.length > 0 && (
                <>
                  <ListBar>
                    <ListTitle>Discharged patients ({left.length})</ListTitle>
                    Discharged before anyone acknowledged the result. Contact the patient or their
                    physician.
                  </ListBar>
                  <CriticalTable
                    label="Critical results of discharged patients"
                    results={left}
                    now={now}
                    onAcknowledge={setPicked}
                  />
                </>
              )}
            </>
          );
        }}
      </LiveSection>

      <ListBar>
        <ListTitle>Recently acknowledged</ListTitle>
      </ListBar>
      <LiveSection read={acks}>
        {(rows) =>
          rows.length === 0 ? (
            <Nothing>No acknowledgements yet.</Nothing>
          ) : (
            <WorkTable
              label="Recently acknowledged"
              head={
                <>
                  <th className={TH}>Time</th>
                  <th className={TH}>MRN</th>
                  <th className={TH}>Result</th>
                  <th className={TH}>Acknowledged by</th>
                  <th className={TH}>Read-back</th>
                  <th className={TH}>Action taken</th>
                </>
              }
            >
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className={cn(TD, "whitespace-nowrap")}>
                    {formatCellTime(a.acknowledged_at, now)}
                  </td>
                  <td className={cn(TD, "whitespace-nowrap")}>{a.mrn}</td>
                  <td className={TD}>{a.result_summary}</td>
                  <td className={TD}>{a.acknowledged_by}</td>
                  <td className={TD}>{a.read_back_text}</td>
                  <td className={TD}>{a.action_taken}</td>
                </tr>
              ))}
            </WorkTable>
          )
        }
      </LiveSection>

      {picked && (
        <AcknowledgeDialog
          result={picked}
          actor={actor}
          onClose={() => setPicked(null)}
          onDone={refresh}
        />
      )}
    </>
  );
}
