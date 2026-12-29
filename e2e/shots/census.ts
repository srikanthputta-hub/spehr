import { FACILITY_NAMES, hoursAgo, type Row, type Tables } from "../mock/data";

/**
 * Fills the small test network up to a hospital-sized one, so a screen is judged with the density it has in use:
 * 18 inpatients per facility with orders, results and notes. Everyone is invented. The same rows every time.
 */
type Case = [complaint: string, diagnosis: string, snomed: string, icd10: string, dept: string];
const CASES: Case[] = [
  [
    "Crushing chest pressure radiating to left arm",
    "Acute Coronary Syndrome",
    "394659003",
    "I24.9",
    "Cardiology",
  ],
  ["Sudden onset right-sided weakness", "Acute Ischemic Stroke", "422504002", "I63.9", "Neurology"],
  [
    "Fever and productive cough for 4 days",
    "Community-Acquired Pneumonia",
    "385093006",
    "J18.9",
    "Pulmonology",
  ],
  [
    "High-grade fever with chills and confusion",
    "Severe Sepsis",
    "91302008",
    "A41.9",
    "Intensive Care Unit",
  ],
  [
    "Leg swelling and breathlessness lying flat",
    "Acute Decompensated Heart Failure",
    "84114007",
    "I50.9",
    "Cardiology",
  ],
  [
    "Severe abdominal pain, started this morning",
    "Acute Appendicitis",
    "74400008",
    "K35.80",
    "General Surgery",
  ],
  [
    "Worsening wheezing for three days",
    "Acute Exacerbation of COPD",
    "195951007",
    "J44.1",
    "Pulmonology",
  ],
  [
    "Burning with urination and flank pain",
    "Acute Pyelonephritis",
    "36689008",
    "N10",
    "Internal Medicine",
  ],
  [
    "Possible hip fracture after slipping on stairs",
    "Hip Fracture",
    "5913000",
    "S72.009A",
    "Orthopedic Surgery",
  ],
  [
    "Very high blood sugar with constant thirst",
    "Hyperglycemic Crisis",
    "44054006",
    "E11.65",
    "Endocrinology",
  ],
];
const FEMALE = [
  "Mary",
  "Linda",
  "Ruth",
  "Priya",
  "Grace",
  "Alice",
  "Helen",
  "Rosa",
  "Mei",
  "Julia",
];
const MALE = [
  "James",
  "Omar",
  "Victor",
  "Samuel",
  "Luis",
  "Henry",
  "Raj",
  "Paul",
  "Frank",
  "George",
];
const LAST = [
  "Anderson",
  "Patel",
  "Nguyen",
  "Garcia",
  "Kelly",
  "Khan",
  "Murphy",
  "Rivera",
  "Chen",
  "Bailey",
  "Cooper",
  "Howard",
  "Singh",
  "Torres",
  "Walker",
  "Young",
  "Adams",
  "Reed",
  "Clark",
];
const ALLERGIES = [
  "NKDA",
  "Penicillin (Hives)",
  "NKDA",
  "Sulfa (Rash)",
  "NKDA",
  "Codeine (Nausea)",
  "Latex",
];
const PAYERS = ["Medicare", "Aetna", "Medicaid", "Cigna", "UnitedHealthcare"];
type Lab = [name: string, loinc: string, unit: string, lo: number, hi: number, decimals: number];
const LABS: Lab[] = [
  ["Sodium", "2951-2", "mmol/L", 135, 145, 0],
  ["Potassium", "2823-3", "mmol/L", 3.5, 5.1, 1],
  ["Creatinine", "2160-0", "mg/dL", 0.6, 1.3, 1],
  ["Glucose", "2345-7", "mg/dL", 70, 140, 0],
  ["WBC", "6690-2", "10*3/uL", 4, 11, 1],
  ["Hemoglobin", "718-7", "g/dL", 12, 17, 1],
  ["Platelets", "777-3", "10*3/uL", 150, 400, 0],
  ["Lactate", "2524-7", "mmol/L", 0.5, 2.2, 1],
];
const MEDS = [
  ["Ceftriaxone", "1 g", "IV", "Daily", "2193"],
  ["Enoxaparin", "40 mg", "SubQ", "Daily", "67108"],
  ["Pantoprazole", "40 mg", "IV", "Daily", "40790"],
  ["Metoprolol", "25 mg", "PO", "BID", "6918"],
  ["Acetaminophen", "650 mg", "PO", "Q6H PRN", "161"],
  ["Furosemide", "40 mg", "IV", "BID", "4603"],
] as const;

function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

export function fillCensus(t: Tables, perFacility = 18): void {
  const rnd = random(7);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const template = t.patients[0];
  const bed = t.bed_management[0];
  const labRow = t.lab_orders[0];
  const medRow = t.medication_orders[0];
  const radRow = t.radiology_orders[0];

  FACILITY_NAMES.forEach((facility, f) => {
    for (let r = 106; r <= 110; r++)
      for (const letter of ["A", "B"])
        t.bed_management.push({
          ...bed,
          id: `bed-${f}-${r}-${letter}`,
          facility_name: facility,
          room_number: String(r),
          bed_letter: letter,
          status: "Available",
          current_patient_mrn: null,
        });
    const free = t.bed_management.filter(
      (b) => b.facility_name === facility && !b.current_patient_mrn,
    );
    const have = t.patients.filter(
      (p) => p.facility_name === facility && p.status === "Admitted",
    ).length;
    for (let i = 0; i < perFacility - have && free[i]; i++) {
      const [complaint, diagnosis, snomed, icd10, dept] = CASES[(i + f) % CASES.length];
      const female = rnd() < 0.5;
      const first = pick(female ? FEMALE : MALE);
      const last = LAST[(i * 5 + f * 3) % LAST.length];
      const age = 28 + Math.floor(rnd() * 60);
      const mrn = `MRN-${600000 + f * 1000 + i}`;
      const hours = 1 + rnd() * 20;
      const sick = rnd() < 0.2;
      const name = `${first} ${last}`;
      Object.assign(free[i], { status: "Occupied", current_patient_mrn: mrn });
      t.patients.push({
        ...template,
        id: `00000000-0000-4000-9000-${mrn.slice(4).padStart(12, "0")}`,
        mrn,
        name,
        first_name: first,
        last_name: last,
        age,
        dob: `${2026 - age}-0${1 + Math.floor(rnd() * 9)}-1${Math.floor(rnd() * 9)}`,
        gender: female ? "female" : "male",
        biological_sex: female ? "female" : "male",
        chief_complaint: complaint,
        diagnosis,
        snomed_codes: [snomed],
        icd10_codes: [icd10],
        assigned_department: dept,
        facility_name: facility,
        room: `${free[i].room_number}-${free[i].bed_letter}`,
        allergies: pick(ALLERGIES),
        insurance_provider: pick(PAYERS),
        code_status: rnd() < 0.12 ? "DNR" : "Full Code",
        hr: sick ? 118 : 66 + Math.floor(rnd() * 28),
        bp_systolic: sick ? 92 : 108 + Math.floor(rnd() * 40),
        bp_diastolic: sick ? 54 : 62 + Math.floor(rnd() * 22),
        spo2: sick ? 90 : 95 + Math.floor(rnd() * 5),
        rr: sick ? 24 : 14 + Math.floor(rnd() * 5),
        temp: sick ? 102.1 : 98.2,
        temp_f: sick ? 102.1 : 98.2,
        admission_time: hoursAgo(hours),
        created_at: hoursAgo(hours),
        updated_at: hoursAgo(hours),
        target_discharge_at: hoursAgo(rnd() * 8 - 5),
        meds_due_count: Math.floor(rnd() * 4),
        unread_labs_alert: rnd() < 0.3,
      });
      t.conditions.push({
        ...t.conditions[0],
        id: `condition-${mrn}`,
        mrn,
        patient_name: name,
        display_text: diagnosis,
        snomed_code: snomed,
        snomed_display: diagnosis,
        icd10_code: icd10,
        icd10_display: diagnosis,
      });

      LABS.slice(0, 5 + Math.floor(rnd() * 3)).forEach((l, n) => {
        const waiting = i % 5 === 0 && n > 3;
        t.lab_orders.push(
          labOrder(
            labRow,
            l,
            { mrn, name, facility, diagnosis },
            `${mrn}-${n}`,
            waiting ? 0.3 : Math.max(0.6, hours - 1),
            waiting ? null : rnd(),
          ),
        );
      });
      MEDS.slice(i % 3, (i % 3) + 3).forEach(([drug, dose, route, frequency, rxcui], n) => {
        const queued = i % 4 === 0 && n === 0;
        t.medication_orders.push({
          ...medRow,
          id: `med-${mrn}-${n}`,
          mrn,
          patient_mrn: mrn,
          patient_name: name,
          facility_name: facility,
          medication_name: drug,
          drug_name: drug,
          dose,
          route,
          frequency,
          rxnorm_code: rxcui,
          status: queued ? "Pending Verification" : "Administered",
          verified_by: queued ? null : "Elena Rostova, PharmD",
          created_at: hoursAgo(queued ? 0.1 + n / 10 : Math.max(0.5, hours - 0.5)),
          administered_at: queued ? null : hoursAgo(Math.max(0.2, hours - 0.8)),
        });
      });
      if (i % 2 === 0)
        t.radiology_orders.push({
          ...radRow,
          id: `rad-${mrn}`,
          patient_mrn: mrn,
          patient_name: name,
          facility_name: facility,
          exam_type: i % 4 ? "Chest X-ray" : "CT Head without contrast",
          modality: i % 4 ? "XR" : "CT",
          body_part: i % 4 ? "Chest" : "Head",
          snomed_code: i % 4 ? "399208008" : "169069000",
          snomed_display: i % 4 ? "Plain chest X-ray" : "CT of head without contrast",
          clinical_indication: diagnosis,
          status: i % 6 === 0 ? "ordered" : "Reported",
          resulted_at: i % 6 === 0 ? null : hoursAgo(hours / 2),
          report_text: i % 6 === 0 ? null : "No acute abnormality.",
          impression: i % 6 === 0 ? null : "No acute abnormality.",
          ordered_at: hoursAgo(hours),
          created_at: hoursAgo(hours),
          accession_no: `RAD261${mrn.slice(4)}`,
        });
    }
  });

  // One chart with a real stay: repeated labs, several drugs and notes.
  const p = t.patients.find((x) => x.mrn === "MRN-100002")!;
  const who = {
    mrn: p.mrn as string,
    name: p.name as string,
    facility: p.facility_name as string,
    diagnosis: p.diagnosis as string,
  };
  LABS.forEach((l, n) =>
    [8, 5.5, 3, 1].forEach((h, k) =>
      t.lab_orders.push(
        labOrder(labRow, l, who, `rich-${n}-${k}`, h, Math.min(0.999, 0.95 - k * 0.17 + n * 0.01)),
      ),
    ),
  );
  MEDS.slice(1, 5).forEach(([drug, dose, route, frequency, rxcui], n) =>
    t.medication_orders.push({
      ...medRow,
      id: `rich-med-${n}`,
      mrn: p.mrn,
      patient_mrn: p.mrn,
      patient_name: p.name,
      facility_name: p.facility_name,
      medication_name: drug,
      drug_name: drug,
      dose,
      route,
      frequency,
      rxnorm_code: rxcui,
      status: "Administered",
      verified_by: "Elena Rostova, PharmD",
      created_at: hoursAgo(8 - n),
      administered_at: hoursAgo(7.5 - n),
    }),
  );
  [
    [
      "History and Physical",
      8.5,
      "58-year-old man with three days of productive cough and fever. Right basal crackles. Chest film shows right lower lobe consolidation. Admit, IV antibiotics avoiding penicillins, oxygen to keep saturation above 92%.",
    ],
    [
      "Progress Note",
      3,
      "Afebrile since midday, work of breathing improved. White count falling. Continue azithromycin and ceftriaxone, repeat labs in the morning.",
    ],
  ].forEach(([note_type, h, content], n) =>
    t.provider_notes.push({
      ...t.provider_notes[0],
      id: `rich-note-${n}`,
      patient_mrn: p.mrn,
      note_type,
      content,
      signed_at: hoursAgo(h as number),
    }),
  );
}

function labOrder(
  base: Row,
  [name, loinc, unit, lo, hi, d]: Lab,
  p: { mrn: string; name: string; facility: string; diagnosis: string },
  id: string,
  hours: number,
  level: number | null,
): Row {
  const row = {
    ...base,
    id: `lab-${id}`,
    patient_mrn: p.mrn,
    patient_name: p.name,
    facility_name: p.facility,
    clinical_condition: p.diagnosis,
    test_type: name,
    loinc_code: loinc,
    loinc_display: name,
    created_at: hoursAgo(hours),
    updated_at: hoursAgo(hours),
    collected_at: hoursAgo(hours),
  };
  if (level === null)
    return { ...row, status: "Ordered", result_value: null, results_data: null, resulted_at: null };
  const value = (lo + (hi - lo) * (level * 1.5 - 0.2)).toFixed(d);
  const flag = +value > hi ? "HIGH" : +value < lo ? "LOW" : "NORMAL";
  return {
    ...row,
    status: "Reported",
    resulted_at: hoursAgo(Math.max(0.1, hours - 0.4)),
    result_value: `${name}: ${value} ${unit} [${flag}]  (Reference ${lo}–${hi} ${unit})`,
    results_data: [{ test: name, value: +value, unit, range: `${lo}–${hi}`, flag }],
  };
}
