import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatDate, formatDateTime } from "@/lib/format";
import { attendingFor } from "@/lib/medical-staff";
import { useChart } from "@/components/chart/chart-context";
import { Card } from "@/components/chart/WidgetHeader";

/** Triage details and the visits of this admission. */
export function EncounterView() {
  const { patient } = useChart();
  const complaint = presentingComplaint(patient.chief_complaint) || "—";
  const triage: [string, string][] = [
    ["Triage note", "—"],
    ["ED triage level", "URGENT"],
    ["Stated complaint", complaint],
    ["Chief complaint", complaint],
    ["Condition", "—"],
    ["Arrival", formatDateTime(patient.admission_time)],
    ["Arrival mode", "No Ambulance"],
    ["Triaged at", formatDateTime(patient.admission_time)],
    ["ED location", "SA Main ED"],
    ["Area or station", patient.room ?? "Acute A11"],
  ];
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card id="encounter" title="Triage">
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[13px]">
          {triage.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card title="Visits">
        <ul className="divide-y divide-border text-[13px]">
          <li className="grid grid-cols-[100px_1fr] px-3 py-2">
            <span className="text-muted-foreground">{formatDate(patient.admission_time)}</span>
            <span>
              Emergency Department
              <span className="block text-muted-foreground">{complaint}</span>
            </span>
          </li>
          <li className="grid grid-cols-[100px_1fr] px-3 py-2">
            <span className="text-muted-foreground">{formatDate(patient.admission_time)}</span>
            <span>
              {patient.assigned_department ?? "Inpatient"}
              {patient.room ? ` (${patient.room})` : ""}
              <span className="block text-muted-foreground">
                {attendingFor(patient.facility_name, patient.mrn, patient.assigned_department).name}
              </span>
            </span>
          </li>
        </ul>
      </Card>
    </div>
  );
}
