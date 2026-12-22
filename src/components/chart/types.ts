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
}

export interface LabRow {
  id: string;
  test_type: string | null;
  loinc_code?: string | null;
  loinc_display?: string | null;
  status: string | null;
  result_value: string | null;
  ordered_by: string | null;
  created_at: string | null;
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
