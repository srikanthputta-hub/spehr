/** Test rows. Every value here is made up. */
import type { AlertRow, LabRow, MedOrderRow, PatientRecord, RadRow } from "../types";

export const lab = (
  id: string,
  test: string,
  value: string | null,
  at: string,
  o = {},
): LabRow => ({
  id,
  test_type: test,
  status: "Reported",
  result_value: value,
  ordered_by: "Dr. A",
  created_at: at,
  ...o,
});
export const med = (o: Partial<MedOrderRow> = {}): MedOrderRow => ({
  id: "m1",
  medication_name: "Cefepime",
  drug_name: null,
  medication: null,
  dose: "2 g",
  route: "IV",
  frequency: "Q8H",
  status: "Administered",
  administered_at: "2026-12-22T10:00:00Z",
  created_at: "2026-12-22T09:50:00Z",
  approved_at: null,
  dispensed_at: null,
  administered_by: null,
  verified_by: null,
  ordering_physician: null,
  ...o,
});
export const alert = (o: Partial<AlertRow> = {}): AlertRow => ({
  id: "a1",
  kind: "Drug-Allergy",
  drug: "Amoxicillin",
  drug_b: null,
  allergy_name: "Penicillin",
  family:
    '⚠ Allergy Conflict — amoxicillin matches "Penicillin" · Value Sets: Penicillin Class Drugs [rule1-drug-allergy:723] (amoxicillin)',
  severity: "high",
  status: "Rejected",
  created_at: "2026-12-22T09:00:00Z",
  decided_at: "2026-12-22T09:01:00Z",
  decided_by: "Auto (simulation)",
  medication_order_id: null,
  ...o,
});
export const scan = (o: Partial<RadRow> = {}): RadRow =>
  ({
    id: "r1",
    exam_type: "Chest X-ray",
    status: "Reported",
    impression: "No acute abnormality.",
    report_text: null,
    ordered_at: "2026-12-22T09:10:00Z",
    resulted_at: "2026-12-22T09:40:00Z",
    created_at: "2026-12-22T09:10:00Z",
    ...o,
  }) as RadRow;
export const patient = (o: Partial<PatientRecord> = {}): PatientRecord =>
  ({
    id: "p1",
    mrn: "MRN-1",
    gender: "female",
    admission_time: "2026-12-22T08:00:00Z",
    assigned_department: "Oncology",
    room: "1-A",
    ...o,
  }) as PatientRecord;
