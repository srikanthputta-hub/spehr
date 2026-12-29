export interface PatientRecord {
  id: string;
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  age: number | null;
  dob: string | null;
  gender: string | null;
  room: string | null;
  code_status: string | null;
  chief_complaint: string | null;
  diagnosis: string | null;
  hr: number | null;
  bp_systolic: number | null;
  bp_diastolic: number | null;
  spo2: number | null;
  rr: number | null;
  temp: number | null;
  snomed_codes: string[] | null;
  icd10_codes: string[] | null;
  admission_time: string | null;
  facility_name: string | null;
  assigned_department?: string | null;
  allergies: string | null;
  environmental_allergies: string | null;
  past_medical_history: string | null;
  past_surgical_history: string | null;
  family_history: string | null;
  current_medications: string | null;
  admission_source: string | null;
  status?: string | null;
  discharge_time?: string | null;
  discharge_summary?: string | null;
  insurance_provider?: string | null;
  insurance_policy_number?: string | null;
  guarantor?: string | null;
  primary_care_physician?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_relationship?: string | null;
  emergency_contact_phone?: string | null;
}

export interface LabRow {
  id: string;
  test_type: string | null;
  loinc_code?: string | null;
  loinc_display?: string | null;
  status: string | null;
  result_value: string | null;
  ordered_by: string | null;
  /** When it was released, for a released result; otherwise when it was ordered. */
  created_at: string | null;
  ordered_at?: string | null;
}
export interface MedRow {
  id: string;
  medication_name: string | null;
  drug_name: string | null;
  medication: string | null;
  dose: string | null;
  route: string | null;
  status: string | null;
  administered_at: string | null;
  created_at: string | null;
}
export interface NoteRow {
  id: string;
  author_name: string | null;
  author_role: string | null;
  note_type: string | null;
  content: string | null;
  signed_at: string | null;
}

export type RadRow = {
  snomed_code: string | null;
  contrast: boolean | null;
  id: string;
  exam_type: string | null;
  modality: string | null;
  body_part: string | null;
  status: string | null;
  report_text: string | null;
  impression: string | null;
  ordered_at: string | null;
  resulted_at: string | null;
  requested_by: string | null;
  created_at: string | null;
  image_url: string | null;
};

/** A medication order in any status, with who handled it. */
export interface MedOrderRow extends MedRow {
  frequency: string | null;
  approved_at: string | null;
  dispensed_at: string | null;
  administered_by: string | null;
  verified_by: string | null;
  ordering_physician: string | null;
  /** "3 days", "2 doses"; missing for an open-ended order. */
  duration?: string | null;
  /** Discontinued after a dose was given: the status stays "Administered", and no other dose follows. */
  stopped_at?: string | null;
  stopped_by?: string | null;
}

/** A repeat dose charted against an order. The first dose is on the order itself. */
export interface GivenDoseRow {
  id: string;
  medication_order_id: string | null;
  given_at: string | null;
  given_by: string | null;
}

export interface AlertRow {
  id: string;
  kind: string;
  drug: string | null;
  drug_b: string | null;
  allergy_name: string | null;
  family: string | null;
  severity: string | null;
  status: string;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  medication_order_id: string | null;
}
