import { Input } from "@/components/ui/input";
import {
  GENDER_IDENTITY_OPTIONS,
  RELATIONSHIP_OPTIONS,
  SEX_OPTIONS,
  type IntakeRecord,
} from "@/lib/intake-record";
import { ageFromDob } from "@/lib/synthetic-person";
import { Field, FormSection, Select } from "../fields";

const PAYERS = [
  "Blue Cross Blue Shield",
  "Aetna",
  "UnitedHealthcare",
  "Cigna",
  "Humana",
  "Kaiser Permanente",
  "Medicare",
  "Medicaid",
  "Self-Pay",
  "Other",
];

export interface SectionProps {
  intake: IntakeRecord;
  patch: (change: Partial<IntakeRecord>) => void;
}

/** "Select…", or one of the options. */
export function Choice<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
}: {
  name?: string;
  /** The accessible name, where the control has no visible label. */
  label?: string;
  value: T | "";
  options: readonly T[];
  onChange: (value: T | "") => void;
}) {
  return (
    <Select
      name={name}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value as T | "")}
    >
      <option value="">Select…</option>
      {options.map((o) => (
        <option key={o}>{o}</option>
      ))}
    </Select>
  );
}

/** Who the patient is. */
export function PatientSection({
  intake,
  patch,
  mrn,
  setMrn,
}: SectionProps & { mrn: string; setMrn: (mrn: string) => void }) {
  return (
    <FormSection id="admit-patient" title="Patient">
      <Field label="Last name" required>
        <Input
          name="lastName"
          value={intake.lastName}
          onChange={(e) => patch({ lastName: e.target.value })}
        />
      </Field>
      <Field label="First name" required>
        <Input
          name="firstName"
          value={intake.firstName}
          onChange={(e) => patch({ firstName: e.target.value })}
        />
      </Field>
      <Field label="Date of birth">
        <Input
          type="date"
          value={intake.dob}
          onChange={(e) => {
            const dob = e.target.value;
            patch({ dob, age: ageFromDob(dob) ?? intake.age });
          }}
        />
      </Field>
      <Field label="Age" required>
        <Input
          name="age"
          inputMode="numeric"
          value={intake.age || ""}
          onChange={(e) => {
            const age = Number(e.target.value.replace(/[^\d]/g, "")) || 0;
            // A date of birth that no longer agrees with the typed age is cleared, not kept.
            patch({ age, dob: ageFromDob(intake.dob) === age ? intake.dob : "" });
          }}
        />
      </Field>
      <Field label="Biological sex" required>
        <Choice
          name="sex"
          value={intake.sex}
          options={SEX_OPTIONS}
          onChange={(sex) => patch({ sex })}
        />
      </Field>
      <Field label="Gender identity">
        <Choice
          value={intake.genderIdentity}
          options={GENDER_IDENTITY_OPTIONS}
          onChange={(genderIdentity) => patch({ genderIdentity })}
        />
      </Field>
      <Field label="Phone">
        <Input type="tel" value={intake.phone} onChange={(e) => patch({ phone: e.target.value })} />
      </Field>
      <Field label="Occupation">
        <Input value={intake.occupation} onChange={(e) => patch({ occupation: e.target.value })} />
      </Field>
      <Field label="Address" className="col-span-2">
        <Input value={intake.address} onChange={(e) => patch({ address: e.target.value })} />
      </Field>
      <Field label="MRN" className="col-span-2">
        <Input
          name="mrn"
          value={mrn}
          onChange={(e) => setMrn(e.target.value)}
          placeholder="Assigned on admission when left empty"
        />
      </Field>
    </FormSection>
  );
}

/** Whom to call, who pays, and who looks after the patient outside the hospital. */
export function ContactSection({ intake, patch }: SectionProps) {
  return (
    <FormSection id="admit-contact" title="Contact and coverage">
      <Field label="Emergency contact">
        <Input
          value={intake.emergencyName}
          onChange={(e) => patch({ emergencyName: e.target.value })}
        />
      </Field>
      <Field label="Relationship">
        <Choice
          value={intake.emergencyRelationship}
          options={RELATIONSHIP_OPTIONS}
          onChange={(emergencyRelationship) => patch({ emergencyRelationship })}
        />
      </Field>
      <Field label="Emergency phone">
        <Input
          type="tel"
          value={intake.emergencyPhone}
          onChange={(e) => patch({ emergencyPhone: e.target.value })}
        />
      </Field>
      <Field label="Primary care physician">
        <Input value={intake.pcp} onChange={(e) => patch({ pcp: e.target.value })} />
      </Field>
      <Field label="Insurance">
        <Choice
          value={intake.insuranceProvider}
          options={PAYERS}
          onChange={(insuranceProvider) => patch({ insuranceProvider })}
        />
      </Field>
      <Field label="Policy number">
        <Input
          value={intake.insurancePolicy}
          onChange={(e) => patch({ insurancePolicy: e.target.value })}
        />
      </Field>
      <Field label="Guarantor">
        <Input value={intake.guarantor} onChange={(e) => patch({ guarantor: e.target.value })} />
      </Field>
    </FormSection>
  );
}
