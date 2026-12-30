import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatDateTime } from "@/lib/format";
import { attendingFor } from "@/lib/medical-staff";
import { useChart } from "@/components/chart/chart-context";
import { Facts } from "@/components/chart/Facts";
import { NOT_RECORDED } from "@/components/chart/patient-fields";
import { Columns, Section } from "@/components/chart/WidgetHeader";

/** Triage and the visit. The database has no triage columns, so those lines say so instead of showing a usual value. */
export function EncounterView() {
  const { patient, dischargedAt } = useChart();
  return (
    <Columns id="encounter">
      <Section title="Triage and arrival">
        <Facts
          rows={[
            ["Chief complaint", presentingComplaint(patient.chief_complaint) || NOT_RECORDED],
            ["Triage level", NOT_RECORDED],
            ["Arrival mode", NOT_RECORDED],
            ["Triage time", NOT_RECORDED],
            ["Triage note", NOT_RECORDED],
          ]}
        />
      </Section>
      <Section title="This visit">
        <Facts
          rows={[
            ["Admitted", formatDateTime(patient.admission_time, { empty: NOT_RECORDED })],
            ["Department", patient.assigned_department?.trim() || NOT_RECORDED],
            ["Room", patient.room?.trim() || NOT_RECORDED],
            [
              "Attending",
              attendingFor(patient.facility_name, patient.mrn, patient.assigned_department).name,
            ],
            [
              "Discharged",
              dischargedAt === null ? "Still in hospital" : formatDateTime(dischargedAt),
            ],
          ]}
        />
      </Section>
    </Columns>
  );
}
