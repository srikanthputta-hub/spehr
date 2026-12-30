import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatCellTime } from "@/lib/format";
import { patientName, recordTask, type Actor } from "@/lib/worklist-data";
import type { TaskRow } from "@/lib/worklists";
import { cn } from "@/lib/utils";
import { Due, Nothing, PatientCells, TD, TH, WorkTable, type Patients } from "./parts";
import { toastError, toastWithUndo } from "./undo-toast";

/** The nursing tasks of a unit, longest overdue first, finished ones last. */
export function TaskWorklist({
  tasks,
  patients,
  actor,
  facility,
  now,
  onChanged,
}: {
  tasks: TaskRow[];
  patients: Patients;
  actor: Actor;
  facility: string;
  now: number;
  onChanged: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);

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

  if (tasks.length === 0)
    return <Nothing>No nursing task applies to the patients on this unit.</Nothing>;
  return (
    <WorkTable
      label="Tasks"
      head={
        <>
          <th className={TH}>Due</th>
          <th className={TH}>Bed</th>
          <th className={TH}>Patient</th>
          <th className={TH}>Task</th>
          <th className={TH}>Note</th>
          <th className={TH}>
            <span className="sr-only">Action</span>
          </th>
        </>
      }
    >
      {tasks.map((t) => (
        <tr key={t.id} className={cn(t.done && "text-ink-2")}>
          <td className={cn(TD, "whitespace-nowrap")}>
            {t.done ? (
              `Done ${formatCellTime(t.done.created_at, now)}`
            ) : (
              <Due at={t.dueAt} now={now} />
            )}
          </td>
          <PatientCells mrn={t.mrn} patients={patients} />
          <td className={TD}>{t.label}</td>
          <td className={cn(TD, "text-ink-2")}>{t.done ? `By ${t.done.actor}` : t.hint}</td>
          <td className={cn(TD, "text-right")}>
            {!t.done && t.canMarkDone && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy === t.id}
                onClick={() => void markDone(t)}
              >
                Mark done
              </Button>
            )}
          </td>
        </tr>
      ))}
    </WorkTable>
  );
}
