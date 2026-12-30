import { Button } from "@/components/ui/button";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatDateTime } from "@/lib/format";
import { allergyStatus } from "@/lib/allergies";
import { codeStatus } from "@/lib/code-status";
import { lastVitals } from "@/lib/vitals";
import type { UnitData, UnitPatient } from "@/lib/worklist-data";
import {
  buildSbar,
  criticalDueAt,
  dueState,
  type CriticalResult,
  type DoseRow,
  type Sbar,
  type TaskRow,
} from "@/lib/worklists";
import { alertText } from "@/lib/order-basket";
import { listName } from "@/lib/patient-name";
import { cn } from "@/lib/utils";
import { ListBar, ListTitle, Nothing, PatientLink, TD, TH, WorkTable } from "./parts";

/** The handoff for one patient, from the same rows the other worklists show. */
export function sbarFor(
  p: UnitPatient,
  unit: UnitData,
  criticals: CriticalResult[],
  doses: DoseRow[],
  tasks: TaskRow[],
  now: number,
): Sbar {
  const mine = <T extends { mrn: string }>(list: T[]) => list.filter((x) => x.mrn === p.mrn);
  return buildSbar({
    age: p.age,
    sex: p.gender,
    complaint: presentingComplaint(p.chief_complaint),
    diagnosis: p.diagnosis ?? null,
    codeStatus: codeStatus(p.code_status).text,
    history: p.past_medical_history,
    allergies: allergyStatus(p, mine(unit.charted)).text,
    admitted: formatDateTime(p.admission_time),
    targetDischarge: p.target_discharge_at ? formatDateTime(p.target_discharge_at) : null,
    vitals: lastVitals(p, now),
    criticals: mine(criticals).map((c) => ({
      text: `${c.test_name} ${c.result_text}`,
      due: dueState(criticalDueAt(c), now),
    })),
    pendingResults: [
      ...unit.labs.filter((l) => l.patient_mrn === p.mrn).map((l) => l.test_type),
      ...unit.imaging.filter((i) => i.patient_mrn === p.mrn).map((i) => i.exam_type ?? "Imaging"),
    ],
    alerts: [
      ...mine(unit.alerts)
        .filter((a) => a.status === "Pending Review")
        .map((a) => alertText(a.family) || `${a.kind}: ${a.drug}`),
      ...mine(unit.rapid).map(
        (r) => `Rapid response: ${r.trigger_reason ?? "early warning score"}`,
      ),
    ],
    overdueDoses: mine(doses)
      .filter((d) => d.group === "due" && d.dueAt !== null && now > d.dueAt)
      .map((d) => `${d.medication} ${d.detail}`),
    heldOrders: mine(doses)
      .filter((d) => d.group === "not-for-administration" && d.blocked?.startsWith("Held"))
      .map((d) => d.medication),
    openTasks: mine(tasks)
      .filter((t) => !t.done)
      .map((t) => ({ label: t.label, due: t.dueAt === null ? null : dueState(t.dueAt, now) })),
  });
}

const PARTS: Array<[keyof Sbar, string]> = [
  ["situation", "Situation"],
  ["background", "Background"],
  ["assessment", "Assessment"],
  ["recommendation", "Recommendation"],
];

export function ShiftHandoff({
  patients,
  unit,
  criticals,
  doses,
  tasks,
  now,
  unitLabel,
  preparedBy,
}: {
  patients: UnitPatient[];
  unit: UnitData;
  criticals: CriticalResult[];
  doses: DoseRow[];
  tasks: TaskRow[];
  now: number;
  unitLabel: string;
  preparedBy: string;
}) {
  if (patients.length === 0) return <Nothing>No patient is admitted to {unitLabel}.</Nothing>;
  return (
    <>
      <ListBar
        right={
          <Button
            size="sm"
            variant="outline"
            className="print:hidden"
            onClick={() => window.print()}
          >
            Print
          </Button>
        }
      >
        <ListTitle>Shift handoff: {unitLabel}</ListTitle>
        {patients.length} patient{patients.length === 1 ? "" : "s"} · {formatDateTime(now)} ·{" "}
        {preparedBy} · Written from the chart by fixed rules. Check each patient before you hand
        over.
      </ListBar>
      <WorkTable
        label="Shift handoff"
        minWidth="min-w-[960px] print:min-w-0"
        head={
          <>
            <th className={cn(TH, "w-[150px]")}>Patient</th>
            {PARTS.map(([key, title]) => (
              <th key={key} className={TH}>
                {title}
              </th>
            ))}
          </>
        }
      >
        {patients.map((p) => {
          const sbar = sbarFor(p, unit, criticals, doses, tasks, now);
          return (
            <tr key={p.mrn} className="break-inside-avoid">
              <td className={cn(TD, "py-1 align-top")}>
                <span className="block font-semibold">{p.room ?? "No bed"}</span>
                <PatientLink mrn={p.mrn} name={listName(p, p.mrn)} />
              </td>
              {PARTS.map(([key]) => (
                <td key={key} className={cn(TD, "py-1 align-top leading-[18px]")}>
                  <ul>
                    {sbar[key].map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </td>
              ))}
            </tr>
          );
        })}
      </WorkTable>
    </>
  );
}
