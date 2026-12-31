import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ClipboardCheck } from "lucide-react";
import { EmptyState } from "@/components/common/EmptyState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { patientName, recordTask, type Actor, type UnitPatient } from "@/lib/worklist-data";
import type { TaskRow } from "@/lib/worklists";
import { cn } from "@/lib/utils";
import { DueBadge, Panel, TABLE, TD, TH, THEAD, PatientMeta, PHONE_ONLY, WIDE_ONLY } from "./parts";
import { toastError, toastWithUndo } from "./undo-toast";

export function TaskWorklist({
  tasks,
  patients,
  actor,
  facility,
  now,
  onChanged,
}: {
  tasks: TaskRow[];
  patients: Map<string, UnitPatient>;
  actor: Actor;
  facility: string;
  now: number;
  onChanged: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const open = tasks.filter((t) => !t.done);
  const overdue = open.filter((t) => t.dueAt !== null && now > t.dueAt).length;

  const record = (t: TaskRow, event: "done" | "undone") =>
    recordTask({
      mrn: t.mrn,
      facility,
      category: "nursing",
      key: t.key,
      label: t.label,
      event,
      actor,
    });

  const markDone = async (t: TaskRow) => {
    setBusy(t.id);
    try {
      await record(t, "done");
      const p = patients.get(t.mrn);
      toastWithUndo(
        `${t.label}: done`,
        async () => {
          await record(t, "undone");
          await onChanged();
        },
        p ? patientName(p) : t.mrn,
      );
      await onChanged();
    } catch (e) {
      toastError("The task was not saved", e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel
      title={`Tasks (${open.length} open)`}
      note={
        overdue > 0 ? <span className="font-semibold text-critical">{overdue} OVERDUE</span> : null
      }
    >
      {tasks.length === 0 ? (
        <EmptyState
          icon={ClipboardCheck}
          className="border-0 py-8"
          description="No nursing task applies to the patients on this unit."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <thead className={THEAD}>
              <tr>
                <th className={TH}>Due</th>
                <th className={TH}>Patient</th>
                <th className={TH}>Task</th>
                <th className={cn(TH, WIDE_ONLY, "text-right")}>Action</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((t) => {
                const p = patients.get(t.mrn);
                const late = !t.done && t.dueAt !== null && now > t.dueAt;
                const markDoneButton = !t.done && t.canMarkDone && (
                  <Button
                    size="sm"
                    className="max-sm:h-10"
                    variant="outline"
                    disabled={busy === t.id}
                    onClick={() => void markDone(t)}
                  >
                    Mark done
                  </Button>
                );
                return (
                  <tr
                    key={t.id}
                    className={cn(
                      "border-b border-border last:border-0",
                      late && "bg-critical-soft",
                    )}
                  >
                    <td className={TD}>
                      {t.done ? (
                        <StatusBadge status="success" label="Done" />
                      ) : (
                        <DueBadge dueAt={t.dueAt} now={now} />
                      )}
                    </td>
                    <td className={TD}>
                      <Link
                        to="/patient/$mrn"
                        params={{ mrn: t.mrn }}
                        className="font-semibold text-foreground underline-offset-2 hover:underline"
                      >
                        {p ? patientName(p) : t.mrn}
                      </Link>
                      <PatientMeta parts={[t.mrn, `Room ${p?.room ?? "—"}`]} />
                    </td>
                    <td className={TD}>
                      {t.label}
                      <div className="text-xs text-muted-foreground">
                        {t.done ? `${t.done.actor}, ${formatDateTime(t.done.created_at)}` : t.hint}
                      </div>
                      {markDoneButton && (
                        <div className={cn(PHONE_ONLY, "mt-2")}>{markDoneButton}</div>
                      )}
                    </td>
                    <td className={cn(TD, WIDE_ONLY, "text-right")}>{markDoneButton}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
