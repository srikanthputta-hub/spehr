import { useEffect, useState } from "react";
import { codeStatus } from "@/lib/code-status";
import { formatDateTime } from "@/lib/format";
import { loadIntakeFor, type IntakeRecord } from "@/lib/intake-record";
import { PatientInvoicesPanel } from "@/components/chart/PatientInvoicesPanel";
import { WidgetHeader } from "@/components/chart/WidgetHeader";
import { formatDob, NOT_RECORDED } from "@/components/chart/patient-fields";
import { widgetBox } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

export function AdministrativeView({ patient }: { patient: PatientRecord }) {
  // The patient's own record first; the admission form saved on this device only fills what the record lacks.
  const [intake, setIntake] = useState<IntakeRecord | null>(null);
  useEffect(() => {
    setIntake(loadIntakeFor(patient));
  }, [patient]);
  const recorded = (...values: (string | null | undefined)[]) =>
    values.map((v) => v?.trim()).find(Boolean) ?? NOT_RECORDED;
  const contact = patient.emergency_contact_name?.trim()
    ? [
        patient.emergency_contact_name,
        patient.emergency_contact_relationship,
        patient.emergency_contact_phone,
      ]
    : [intake?.emergencyName, intake?.emergencyRelationship, intake?.emergencyPhone];
  const emergency = recorded(contact[0] ? contact.filter(Boolean).join(", ") : null);
  const fullName = `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || "Unknown";
  const dob = formatDob(patient.dob);
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <section className={widgetBox}>
        <WidgetHeader title="Demographics" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[12px]">
          <dt className="text-muted-foreground">Name</dt>
          <dd className="font-semibold text-foreground">{fullName}</dd>
          <dt className="text-muted-foreground">MRN</dt>
          <dd className="font-mono text-foreground">{patient.mrn}</dd>
          <dt className="text-muted-foreground">Date of Birth</dt>
          <dd className="font-mono text-foreground">{dob}</dd>
          <dt className="text-muted-foreground">Age</dt>
          <dd className="text-foreground">
            {patient.age && patient.age > 0 ? patient.age : NOT_RECORDED}
          </dd>
          <dt className="text-muted-foreground">Sex</dt>
          <dd className="text-foreground">{recorded(patient.gender)}</dd>
          <dt className="text-muted-foreground">Room</dt>
          <dd className="font-mono text-foreground">{recorded(patient.room)}</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Encounter / Account" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[12px]">
          <dt className="text-muted-foreground">Account #</dt>
          <dd className="font-mono text-foreground">SE{patient.mrn.slice(-7)}</dd>
          <dt className="text-muted-foreground">Admit Time</dt>
          <dd className="font-mono text-foreground">{formatDateTime(patient.admission_time)}</dd>
          <dt className="text-muted-foreground">Service</dt>
          <dd className="text-foreground">{recorded(patient.assigned_department)}</dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd className="text-foreground">
            {/^discharged$/i.test(patient.status ?? "") ? "Discharged" : "Inpatient"}
          </dd>
          <dt className="text-muted-foreground">Code Status</dt>
          <dd className="text-foreground">{codeStatus(patient.code_status).text}</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Insurance / Payor" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[12px]">
          <dt className="text-muted-foreground">Primary</dt>
          <dd className="text-foreground">
            {recorded(patient.insurance_provider, intake?.insuranceProvider)}
          </dd>
          <dt className="text-muted-foreground">Policy #</dt>
          <dd className="text-foreground">
            {recorded(patient.insurance_policy_number, intake?.insurancePolicy)}
          </dd>
          <dt className="text-muted-foreground">Guarantor</dt>
          <dd className="text-foreground">{recorded(patient.guarantor, intake?.guarantor)}</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Contacts" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[12px]">
          <dt className="text-muted-foreground">Emergency Contact</dt>
          <dd className="text-foreground">{emergency}</dd>
          <dt className="text-muted-foreground">PCP</dt>
          <dd className="text-foreground">
            {recorded(patient.primary_care_physician, intake?.pcp)}
          </dd>
        </dl>
      </section>
      <section className={`${widgetBox} md:col-span-2`}>
        <WidgetHeader title="Invoices (MySPEHR)" />
        <PatientInvoicesPanel mrn={patient.mrn} />
      </section>
    </div>
  );
}
