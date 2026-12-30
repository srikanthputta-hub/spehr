import { MEMORIAL, hoursAgo, type Row, type Tables } from "../mock/data";

/**
 * The front and back office of Memorial with a day's work: discharges with invoices, a clinic day of appointments and
 * two patients in isolation. Runs after fillCensus. Everyone is invented.
 */
const DISCHARGED = [
  "Beatrice Holloway",
  "Desmond Pryce",
  "Yolanda Ferris",
  "Isaac Whitcombe",
  "Noor Rahman",
  "Clement Oduya",
  "Greta Lindqvist",
  "Marcus Tremblay",
  "Agnes Kowalski",
  "Tobias Hartman",
  "Lucille Baptiste",
  "Edwin Sorensen",
  "Farah Aziz",
  "Walter Quigley",
  "Ingrid Solberg",
  "Dominic Reyes",
];
const DIAGNOSES = [
  ["Acute Decompensated Heart Failure", "I50.9", "Heart failure, unspecified"],
  ["Community-Acquired Pneumonia", "J18.9", "Pneumonia, unspecified organism"],
  ["Acute Appendicitis", "K35.80", "Unspecified acute appendicitis"],
  ["Hyperglycemic Crisis in type 2 diabetes", "E11.65", "Type 2 diabetes with hyperglycemia"],
];
const PAYERS = ["Medicare", "Aetna", "Medicaid", "Cigna", "UnitedHealthcare"];
/** Physicians of src/data/medical-staff.json. */
const DOCTORS = ["Dr. Julia Dunmore, MD", "Dr. Quentin Pellegrino, MD", "Dr. Victor Alvarado, MD"];

export function fillOffice(t: Tables): void {
  const patient = t.patients[0];
  const invoice = t.fhir_invoices[0];
  const charge = t.fhir_charge_items[0];
  DISCHARGED.forEach((name, i) => {
    const [first_name, last_name] = name.split(" ");
    const mrn = `MRN-7100${String(i).padStart(2, "0")}`;
    const [diagnosis, icd10, display] = DIAGNOSES[i % DIAGNOSES.length];
    const out = 1 + i * 3.4;
    const days = 1 + (i % 4);
    const paid = i % 3 === 2;
    const subtotal = 850 * days + 162;
    const id = `33333333-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`;
    t.patients.push({
      ...patient,
      id: `44444444-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`,
      mrn,
      name,
      first_name,
      last_name,
      status: "Discharged",
      facility_name: MEMORIAL,
      age: 34 + ((i * 7) % 50),
      gender: i % 2 ? "male" : "female",
      room: `${101 + (i % 9)}-A`,
      diagnosis,
      insurance_provider: PAYERS[i % PAYERS.length],
      admission_time: hoursAgo(out + days * 24),
      discharge_time: hoursAgo(out),
    });
    t.fhir_invoices.push({
      ...invoice,
      id,
      invoice_no: `INV-${mrn.slice(4)}-00001`,
      mrn,
      patient_name: name,
      facility_name: MEMORIAL,
      primary_diagnosis_icd10: icd10,
      primary_diagnosis_display: display,
      subtotal,
      tax: subtotal * 0.05,
      total: subtotal * 1.05,
      status: paid ? "balanced" : "issued",
      issued_at: hoursAgo(out - 0.2),
      paid_at: paid ? hoursAgo(Math.max(0.1, out - 3)) : null,
      payment_origin: paid ? (i % 2 ? "patient-portal" : "auto-pay-timeout") : null,
    });
    t.fhir_charge_items.push(
      {
        ...charge,
        id: `office-room-${i}`,
        invoice_id: id,
        mrn,
        quantity: days,
        amount: 850 * days,
      },
      {
        ...t.fhir_charge_items[1],
        id: `office-lab-${i}`,
        invoice_id: id,
        mrn,
      },
    );
  });

  const inpatients = t.patients.filter(
    (p) => p.facility_name === MEMORIAL && p.status === "Admitted",
  );
  const slot = t.fhir_appointments[0];
  const states = ["fulfilled", "arrived", "booked", "booked", "noshow", "booked", "cancelled"];
  // Two booked at the same time with one physician show side by side.
  [9, 9.5, 10, 10, 11.25, 13, 13.5, 14, 15, 15.5, 16.25, 17].forEach((hour, i) => {
    const p = inpatients[(i * 3) % inpatients.length];
    const start = Date.parse("2026-12-21T00:00:00.000Z") + hour * 3_600_000;
    t.fhir_appointments.push({
      ...slot,
      id: `office-slot-${i}`,
      patient_mrn: p.mrn,
      patient_name: p.name,
      practitioner_name: DOCTORS[i === 3 ? 2 : i % DOCTORS.length],
      service_type: i % 2 ? "Post-discharge review" : "Follow-up Consultation",
      start_time: new Date(start).toISOString(),
      end_time: new Date(start + (i % 3 ? 30 : 45) * 60_000).toISOString(),
      status: states[i % states.length],
      fhir_id: `appt-office-${i}`,
    } satisfies Row);
  });

  const ISOLATION = "Isolation Precaution Diagnoses";
  const id = "vs-isolation-precaution-diagnoses";
  const isolation: Row = {
    ...t.custom_value_sets.find((v) => v.system === "SNOMED CT"),
    id,
    name: ISOLATION,
    codes: [
      {
        code: "186431008",
        display: "Clostridioides difficile infection",
        system: "SNOMED CT",
      },
    ],
  };
  t.custom_value_sets.push(isolation);
  t.value_set_dependencies.push({
    ...t.value_set_dependencies[0],
    id: "dep-isolation",
    consumer: "Auto Admin — Isolation/Status Flags",
    value_set_name: ISOLATION,
    value_set_id: id,
    custom_value_sets: isolation,
    lookup_mode: "by_name",
    purpose: "isolation",
  });
  [inpatients[4], inpatients[9]].forEach((p, i) =>
    t.conditions.push({
      ...t.conditions[0],
      id: `office-isolation-${i}`,
      mrn: p.mrn,
      patient_name: p.name,
      display_text: "Clostridioides difficile infection",
      snomed_code: "186431008",
      snomed_display: "Clostridioides difficile infection",
    }),
  );

  t.patient_transfers = [
    [inpatients[2], "St. Jude Medical Center", "Pending Approval", null],
    [inpatients[7], "City Burn Center", "Pending Approval", null],
    [inpatients[11], "City Burn Center", "Failed", "The deletion worker did not answer."],
  ].map(([p, destination, status, failure], i) => ({
    id: `office-transfer-${i}`,
    patient_mrn: (p as Row).mrn,
    patient_name: (p as Row).name,
    source_facility: (p as Row).facility_name,
    destination_facility: destination,
    requesting_physician: DOCTORS[i % DOCTORS.length],
    reason_for_transfer: ["Cardiac surgery is not offered here", "Burn unit", "Burn unit"][
      i
    ],
    status,
    created_at: new Date(Date.parse("2026-12-21T20:10:00.000Z") - i * 5_400_000).toISOString(),
    approved_by: failure ? "Michael Chen" : null,
    failure_reason: failure,
  }));
}
