import { Printer } from "lucide-react";
import { EmptyState } from "@/components/common/EmptyState";
import { Button } from "@/components/ui/button";
import { currentVitals } from "@/hooks/useVitals";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatDateTime } from "@/lib/format";
import { bannerAllergies } from "@/lib/patient-banner";
import { patientName, type UnitData, type UnitPatient } from "@/lib/worklist-data";
import {
  buildSbar,
  criticalDueAt,
  dueState,
  type CriticalResult,
  type DoseRow,
  type Sbar,
  type TaskRow,
} from "@/lib/worklists";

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
  // Allergies charted during the stay may not be on the patient row yet.
  const charted = mine(unit.charted).map((a) =>
    a.reaction ? `${a.substance} (${a.reaction})` : a.substance,
  );
  return buildSbar({
    age: p.age,
    sex: p.gender,
    complaint: presentingComplaint(p.chief_complaint),
    diagnosis: p.diagnosis ?? null,
    codeStatus: p.code_status,
    history: p.past_medical_history,
    allergies: bannerAllergies(
      [p.allergies, ...charted].filter(Boolean).join(", "),
      p.environmental_allergies,
    ).text,
    admitted: formatDateTime(p.admission_time),
    targetDischarge: p.target_discharge_at ? formatDateTime(p.target_discharge_at) : null,
    vitals: currentVitals(p, now),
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
        .map((a) => a.family || `${a.kind}: ${a.drug}`),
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
  if (patients.length === 0)
    return <EmptyState description={`No patient is admitted to ${unitLabel}.`} />;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <h2 className="text-base font-semibold text-foreground">Shift handoff: {unitLabel}</h2>
          <p className="text-xs text-muted-foreground">
            {patients.length} patient{patients.length === 1 ? "" : "s"} · {formatDateTime(now)} ·{" "}
            {preparedBy} · Written from the chart by rules. Check each patient before you hand over.
          </p>
        </div>
        <Button size="sm" className="ml-auto print:hidden" onClick={() => window.print()}>
          <Printer /> Print
        </Button>
      </div>
      <div className="space-y-3">
        {patients.map((p) => {
          const sbar = sbarFor(p, unit, criticals, doses, tasks, now);
          return (
            <article
              key={p.mrn}
              className="break-inside-avoid rounded-lg border border-border bg-card p-4"
            >
              <h3 className="text-sm font-semibold text-foreground">
                Room {p.room ?? "—"}: {patientName(p)}{" "}
                <span className="font-normal text-muted-foreground">{p.mrn}</span>
              </h3>
              <dl className="mt-2 grid gap-x-6 gap-y-3 md:grid-cols-2 print:grid-cols-2">
                {PARTS.map(([key, label]) => (
                  <div key={key}>
                    <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
                    <dd>
                      <ul className="text-sm text-foreground">
                        {sbar[key].map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ))}
              </dl>
            </article>
          );
        })}
      </div>
    </div>
  );
}
