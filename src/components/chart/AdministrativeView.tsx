import { useEffect, useState } from "react";
import { codeStatus } from "@/lib/code-status";
import { formatDateTime } from "@/lib/format";
import { loadIntakeFor, type IntakeRecord } from "@/lib/intake-record";
import { Facts } from "@/components/chart/Facts";
import { Columns, Section } from "@/components/chart/WidgetHeader";
import { formatDob, NOT_RECORDED } from "@/components/chart/patient-fields";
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
  return (
    <Columns id="demographics">
      <Section title="Demographics">
        <Facts
          rows={[
            ["Name", `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || "Unknown"],
            ["MRN", patient.mrn],
            ["Date of birth", formatDob(patient.dob)],
            ["Age", patient.age && patient.age > 0 ? patient.age : NOT_RECORDED],
            ["Sex", recorded(patient.gender)],
          ]}
        />
      </Section>
      <Section title="Account">
        <Facts
          rows={[
            ["Account #", `SE${patient.mrn.slice(-7)}`],
            ["Admitted", formatDateTime(patient.admission_time, { empty: NOT_RECORDED })],
            ["Service", recorded(patient.assigned_department)],
            ["Room", recorded(patient.room)],
            ["Status", /^discharged$/i.test(patient.status ?? "") ? "Discharged" : "Inpatient"],
            ["Code status", codeStatus(patient.code_status).text],
          ]}
        />
      </Section>
      <Section title="Insurance">
        <Facts
          rows={[
            ["Primary", recorded(patient.insurance_provider, intake?.insuranceProvider)],
            ["Policy #", recorded(patient.insurance_policy_number, intake?.insurancePolicy)],
            ["Guarantor", recorded(patient.guarantor, intake?.guarantor)],
          ]}
        />
      </Section>
      <Section title="Contacts">
        <Facts
          rows={[
            ["Emergency contact", recorded(contact[0] ? contact.filter(Boolean).join(", ") : null)],
            ["PCP", recorded(patient.primary_care_physician, intake?.pcp)],
          ]}
        />
      </Section>
    </Columns>
  );
}
