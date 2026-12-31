import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatDate, formatDateTime } from "@/lib/format";
import { attendingFor } from "@/lib/medical-staff";
import { useChart } from "@/components/chart/chart-context";
import { NOT_RECORDED } from "@/components/chart/patient-fields";
import { Card } from "@/components/chart/WidgetHeader";

/** Triage and the visit. The database has no triage columns, so those lines say so instead of showing a usual value. */
export function EncounterView() {
  const { patient, dischargedAt } = useChart();
  const complaint = presentingComplaint(patient.chief_complaint) || NOT_RECORDED;
  const triage: [string, string][] = [
    ["Triage level", NOT_RECORDED],
    ["Arrival mode", NOT_RECORDED],
    ["Triage time", NOT_RECORDED],
    ["Triage note", NOT_RECORDED],
    ["Chief complaint", complaint],
    ["Admitted", formatDateTime(patient.admission_time, { empty: NOT_RECORDED })],
    ["Room", patient.room?.trim() || NOT_RECORDED],
  ];
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card id="encounter" title="Triage and arrival">
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[13px]">
          {triage.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className={v === NOT_RECORDED ? "text-muted-foreground" : undefined}>{v}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card title="This visit">
        <div className="grid grid-cols-[100px_1fr] px-3 py-2 text-[13px]">
          <span className="text-muted-foreground">
            {formatDate(patient.admission_time, { empty: NOT_RECORDED })}
          </span>
          <span>
            {patient.assigned_department?.trim() || "Department not recorded"}
            {patient.room ? ` (${patient.room})` : ""}
            <span className="block text-muted-foreground">
              {attendingFor(patient.facility_name, patient.mrn, patient.assigned_department).name}
            </span>
            {dischargedAt !== null && (
              <span className="block text-muted-foreground">
                Discharged {formatDateTime(dischargedAt)}
              </span>
            )}
          </span>
        </div>
      </Card>
    </div>
  );
}
