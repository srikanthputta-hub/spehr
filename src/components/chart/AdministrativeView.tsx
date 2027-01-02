import { useEffect, useState, type ReactNode } from "react";
import { codeStatus } from "@/lib/code-status";
import { formatDateTime } from "@/lib/format";
import { loadIntakeFor, type IntakeRecord } from "@/lib/intake-record";
import { PatientInvoicesPanel } from "@/components/chart/PatientInvoicesPanel";
import { WidgetHeader } from "@/components/chart/WidgetHeader";
import { formatDob, NOT_RECORDED, sentence } from "@/components/chart/patient-fields";
import { widgetBox } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";
import { cn } from "@/lib/utils";

/** One line of a card; a value nobody recorded is greyed. */
const Row = ({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) => (
  <>
    <dt className="text-slate-600">{label}</dt>
    <dd
      className={cn(
        "min-w-0 break-words tabular-nums",
        children === NOT_RECORDED ? "text-slate-500" : "text-slate-800",
        className,
      )}
    >
      {children}
    </dd>
  </>
);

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
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[max(0.75rem,11px)]">
          <Row label="Name" className="font-semibold">
            {fullName}
          </Row>
          <Row label="MRN" className="font-mono">
            {patient.mrn}
          </Row>
          <Row label="Date of Birth">{dob}</Row>
          <Row label="Age">{patient.age && patient.age > 0 ? patient.age : NOT_RECORDED}</Row>
          <Row label="Sex">{sentence(recorded(patient.gender))}</Row>
          <Row label="Room">{recorded(patient.room)}</Row>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Encounter / Account" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[max(0.75rem,11px)]">
          <Row label="Account #" className="font-mono">
            SE{patient.mrn.slice(-7)}
          </Row>
          <Row label="Admit Time">{formatDateTime(patient.admission_time)}</Row>
          <Row label="Service">{recorded(patient.assigned_department)}</Row>
          <Row label="Status">
            {/^discharged$/i.test(patient.status ?? "") ? "Discharged" : "Inpatient"}
          </Row>
          <Row label="Code Status">{codeStatus(patient.code_status).text}</Row>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Insurance / Payor" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[max(0.75rem,11px)]">
          <Row label="Primary">
            {recorded(patient.insurance_provider, intake?.insuranceProvider)}
          </Row>
          <Row label="Policy #">
            {recorded(patient.insurance_policy_number, intake?.insurancePolicy)}
          </Row>
          <Row label="Guarantor">{recorded(patient.guarantor, intake?.guarantor)}</Row>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Contacts" />
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 px-3 py-2 text-[max(0.75rem,11px)]">
          <Row label="Emergency Contact">{emergency}</Row>
          <Row label="PCP">{recorded(patient.primary_care_physician, intake?.pcp)}</Row>
        </dl>
      </section>
      <section className={`${widgetBox} md:col-span-2`}>
        <WidgetHeader title="Invoices (MySPEHR)" />
        <PatientInvoicesPanel mrn={patient.mrn} />
      </section>
    </div>
  );
}
