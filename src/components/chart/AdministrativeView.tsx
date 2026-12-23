import { useEffect, useState } from "react";
import { formatDateTime } from "@/lib/format";
import { loadIntakeFor, type IntakeRecord } from "@/lib/intake-record";
import { WidgetHeader } from "@/components/chart/WidgetHeader";
import { formatDob, mockAgeFromName } from "@/components/chart/patient-fields";
import { widgetBox } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

export function AdministrativeView({ patient }: { patient: PatientRecord }) {
  const [intake, setIntake] = useState<IntakeRecord | null>(null);
  useEffect(() => {
    setIntake(loadIntakeFor(patient));
  }, [patient]);
  const emergency = intake?.emergencyName
    ? `${intake.emergencyRelationship ? `${intake.emergencyRelationship} — ` : ""}${intake.emergencyName}${intake.emergencyPhone ? `, ${intake.emergencyPhone}` : ""}`
    : "Not on file";
  const fullName = `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || "Unknown";
  const age = mockAgeFromName(patient.first_name, patient.age);
  const dob = formatDob(patient.dob);
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <section className={widgetBox}>
        <WidgetHeader title="Demographics" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[13px]">
          <dt className="text-muted-foreground">Name</dt>
          <dd className="font-semibold text-foreground">{fullName}</dd>
          <dt className="text-muted-foreground">MRN</dt>
          <dd className="font-mono text-foreground">{patient.mrn}</dd>
          <dt className="text-muted-foreground">Date of Birth</dt>
          <dd className="font-mono text-foreground">{dob}</dd>
          <dt className="text-muted-foreground">Age</dt>
          <dd className="text-foreground">{age}</dd>
          <dt className="text-muted-foreground">Sex</dt>
          <dd className="text-foreground">{patient.gender ?? "—"}</dd>
          <dt className="text-muted-foreground">Room</dt>
          <dd className="font-mono text-foreground">{patient.room ?? "—"}</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Encounter / Account" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[13px]">
          <dt className="text-muted-foreground">Account #</dt>
          <dd className="font-mono text-foreground">SE{patient.mrn.slice(-7)}</dd>
          <dt className="text-muted-foreground">Admit Time</dt>
          <dd className="font-mono text-foreground">{formatDateTime(patient.admission_time)}</dd>
          <dt className="text-muted-foreground">Service</dt>
          <dd className="text-foreground">{patient.assigned_department ?? "Emergency Medicine"}</dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd className="text-foreground">
            {/^discharged$/i.test(patient.status ?? "") ? "Discharged" : "Inpatient"}
          </dd>
          <dt className="text-muted-foreground">Code Status</dt>
          <dd className="text-foreground">{patient.code_status ?? "Full Code"}</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Insurance / Payor" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[13px]">
          <dt className="text-muted-foreground">Primary</dt>
          <dd className="text-foreground">Blue Cross — PPO</dd>
          <dt className="text-muted-foreground">Policy #</dt>
          <dd className="font-mono text-foreground">BC{patient.mrn.slice(-6)}</dd>
          <dt className="text-muted-foreground">Group</dt>
          <dd className="font-mono text-foreground">GRP-002841</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Contacts" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[13px]">
          <dt className="text-muted-foreground">Emergency Contact</dt>
          <dd className="text-foreground">{emergency}</dd>
          <dt className="text-muted-foreground">PCP</dt>
          <dd className="text-foreground">{intake?.pcp || "Not on file"}</dd>
        </dl>
      </section>
    </div>
  );
}
