import { useEffect, useState } from "react";
import { formatDateTime } from "@/lib/format";
import { loadIntakeFor, type IntakeRecord } from "@/lib/intake-record";
import { PatientInvoicesPanel } from "@/components/chart/PatientInvoicesPanel";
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
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[12px]">
          <dt className="text-slate-600">Name</dt>
          <dd className="font-semibold text-slate-800">{fullName}</dd>
          <dt className="text-slate-600">MRN</dt>
          <dd className="font-mono text-slate-800">{patient.mrn}</dd>
          <dt className="text-slate-600">Date of Birth</dt>
          <dd className="font-mono text-slate-800">{dob}</dd>
          <dt className="text-slate-600">Age</dt>
          <dd className="text-slate-800">{age}</dd>
          <dt className="text-slate-600">Sex</dt>
          <dd className="text-slate-800">{patient.gender ?? "—"}</dd>
          <dt className="text-slate-600">Room</dt>
          <dd className="font-mono text-slate-800">{patient.room ?? "—"}</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Encounter / Account" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[12px]">
          <dt className="text-slate-600">Account #</dt>
          <dd className="font-mono text-slate-800">SE{patient.mrn.slice(-7)}</dd>
          <dt className="text-slate-600">Admit Time</dt>
          <dd className="font-mono text-slate-800">{formatDateTime(patient.admission_time)}</dd>
          <dt className="text-slate-600">Service</dt>
          <dd className="text-slate-800">{patient.assigned_department ?? "Emergency Medicine"}</dd>
          <dt className="text-slate-600">Status</dt>
          <dd className="text-slate-800">Inpatient</dd>
          <dt className="text-slate-600">Code Status</dt>
          <dd className="text-slate-800">{patient.code_status ?? "Full Code"}</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Insurance / Payor" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[12px]">
          <dt className="text-slate-600">Primary</dt>
          <dd className="text-slate-800">Blue Cross — PPO</dd>
          <dt className="text-slate-600">Policy #</dt>
          <dd className="font-mono text-slate-800">BC{patient.mrn.slice(-6)}</dd>
          <dt className="text-slate-600">Group</dt>
          <dd className="font-mono text-slate-800">GRP-002841</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Contacts" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[12px]">
          <dt className="text-slate-600">Emergency Contact</dt>
          <dd className="text-slate-800">{emergency}</dd>
          <dt className="text-slate-600">PCP</dt>
          <dd className="text-slate-800">{intake?.pcp || "Not on file"}</dd>
        </dl>
      </section>
      <section className={`${widgetBox} md:col-span-2`}>
        <WidgetHeader title="Invoices (MySPEHR)" />
        <PatientInvoicesPanel mrn={patient.mrn} />
      </section>
    </div>
  );
}
