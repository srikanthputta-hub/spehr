import { NOW } from "../env";

/**
 * A small invented network: 5 facilities, 12 patients. Everyone here is made up. Rows have the columns the screens
 * read; a test that needs something else changes the tables of its own backend.
 */
export type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;

export const MEMORIAL = "Memorial Hospital";
export const CITY = "City General Infirmary";
const JUDE = "St. Jude Medical Center";
const COUNTY = "County Health Pavilion";
const SRIK = "Srik Health Clinic";
export const FACILITY_NAMES = [MEMORIAL, JUDE, CITY, COUNTY, SRIK];

const HOUR = 3_600_000;
export const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * HOUR).toISOString();

type Vitals = { hr: number; sys: number; dia: number; spo2: number; rr: number; temp: number };
const WELL: Vitals = { hr: 76, sys: 118, dia: 74, spo2: 98, rr: 15, temp: 98.4 };

type Person = {
  mrn: string;
  first: string;
  last: string;
  age: number;
  sex: "male" | "female";
  facility: string;
  room: string;
  complaint: string;
  diagnosis: string;
  snomed: string;
  icd10: string;
  allergies?: string;
  code?: string;
  vitals?: Partial<Vitals>;
  hours?: number;
};

/** Named, because the tests are about them. */
export const STROKE: Person = {
  mrn: "MRN-100001",
  first: "Edith",
  last: "Marlowe",
  age: 71,
  sex: "female",
  facility: MEMORIAL,
  room: "101-A",
  complaint: "Sudden left-sided weakness and slurred speech",
  diagnosis: "Acute Ischemic Stroke",
  snomed: "422504002",
  icd10: "I63.9",
  vitals: { sys: 162, dia: 88, hr: 88 },
  hours: 2,
};
export const PENICILLIN: Person = {
  mrn: "MRN-100002",
  first: "Tobias",
  last: "Fenwick",
  age: 58,
  sex: "male",
  facility: MEMORIAL,
  room: "101-B",
  complaint: "Productive cough and fever for three days",
  diagnosis: "Community-Acquired Pneumonia",
  snomed: "385093006",
  icd10: "J18.9",
  allergies: "Penicillin (Hives)",
  vitals: { spo2: 93, temp: 101.3, hr: 98, rr: 21 },
  hours: 9,
};
/** Oxygen saturation far enough below 90% that no reading of the vitals model is above it. */
export const HYPOXIC: Person = {
  mrn: "MRN-100003",
  first: "Ines",
  last: "Calloway",
  age: 66,
  sex: "female",
  facility: MEMORIAL,
  room: "102-A",
  complaint: "Worsening shortness of breath",
  diagnosis: "COPD Exacerbation",
  snomed: "195951007",
  icd10: "J44.1",
  code: "DNR",
  vitals: { spo2: 84, rr: 25, hr: 104 },
  hours: 14,
};
export const DIABETIC: Person = {
  mrn: "MRN-100004",
  first: "Marcus",
  last: "Oyelaran",
  age: 45,
  sex: "male",
  facility: MEMORIAL,
  room: "102-B",
  complaint: "Excessive thirst and frequent urination",
  diagnosis: "Type 2 Diabetes Mellitus with Hyperglycemia",
  snomed: "44054006",
  icd10: "E11.65",
  allergies: "Sulfa",
  hours: 20,
};

export const PEOPLE: Person[] = [
  STROKE,
  PENICILLIN,
  HYPOXIC,
  DIABETIC,
  {
    mrn: "MRN-200001",
    first: "Priscilla",
    last: "Nakagawa",
    age: 34,
    sex: "female",
    facility: CITY,
    room: "101-A",
    complaint: "Severe abdominal pain, started this morning",
    diagnosis: "Acute Appendicitis",
    snomed: "74400008",
    icd10: "K35.80",
    allergies: "Latex",
  },
  {
    mrn: "MRN-200002",
    first: "Walter",
    last: "Brandvold",
    age: 79,
    sex: "male",
    facility: CITY,
    room: "101-B",
    complaint: "Swollen legs and breathlessness lying flat",
    diagnosis: "Heart Failure",
    snomed: "84114007",
    icd10: "I50.9",
    code: "DNI",
  },
  {
    mrn: "MRN-300001",
    first: "Amara",
    last: "Lindqvist",
    age: 52,
    sex: "female",
    facility: JUDE,
    room: "103-A",
    complaint: "Palpitations",
    diagnosis: "Atrial Fibrillation",
    snomed: "49436004",
    icd10: "I48.91",
  },
  {
    mrn: "MRN-300002",
    first: "Gideon",
    last: "Ashcombe",
    age: 63,
    sex: "male",
    facility: JUDE,
    room: "103-B",
    complaint: "Planned chemotherapy",
    diagnosis: "Malignant Neoplasm of Colon",
    snomed: "363406005",
    icd10: "C18.9",
  },
  {
    mrn: "MRN-400001",
    first: "Noor",
    last: "Vantongeren",
    age: 29,
    sex: "female",
    facility: COUNTY,
    room: "104-A",
    complaint: "Wheezing and chest tightness",
    diagnosis: "Asthma",
    snomed: "195967001",
    icd10: "J45.901",
  },
  {
    mrn: "MRN-400002",
    first: "Silas",
    last: "Drummond",
    age: 41,
    sex: "male",
    facility: COUNTY,
    room: "104-B",
    complaint: "Wrist pain after a fall",
    diagnosis: "Fracture of Distal Radius",
    snomed: "263102004",
    icd10: "S52.501A",
  },
  {
    mrn: "MRN-500001",
    first: "Beatriz",
    last: "Holloway",
    age: 48,
    sex: "female",
    facility: SRIK,
    room: "105-A",
    complaint: "Fatigue and weight gain",
    diagnosis: "Hypothyroidism",
    snomed: "40930008",
    icd10: "E03.9",
  },
];

/** The twelfth: gone home, with a paid invoice. */
export const DISCHARGED = { mrn: "MRN-100099", name: "Harriet Swinburne" };

const nameOf = (p: Person) => `${p.first} ${p.last}`;

function patientRow(p: Person, i: number): Row {
  const v = { ...WELL, ...p.vitals };
  const at = hoursAgo(p.hours ?? 5 + i);
  return {
    id: `00000000-0000-4000-8000-${p.mrn.slice(4).padStart(12, "0")}`,
    mrn: p.mrn,
    name: nameOf(p),
    first_name: p.first,
    last_name: p.last,
    dob: `${2026 - p.age}-03-14`,
    age: p.age,
    gender: p.sex,
    biological_sex: p.sex,
    code_status: p.code ?? "Full Code",
    chief_complaint: p.complaint,
    diagnosis: p.diagnosis,
    room: p.room,
    hr: v.hr,
    bp_systolic: v.sys,
    bp_diastolic: v.dia,
    spo2: v.spo2,
    rr: v.rr,
    temp: v.temp,
    temp_f: v.temp,
    address: `${100 + i} Example Lane, Madison`,
    admission_time: at,
    created_at: at,
    updated_at: at,
    discharge_time: null,
    status: "Admitted",
    facility_name: p.facility,
    assigned_department: "Internal Medicine",
    allergies: p.allergies ?? "NKDA",
    environmental_allergies: null,
    past_medical_history: "Hypertension, Gout",
    past_surgical_history: "Appendectomy 2008",
    family_history: "Father living, hypertension",
    current_medications: "Lisinopril 10 mg PO Daily",
    insurance_provider: "Medicare",
    snomed_codes: [p.snomed],
    icd10_codes: [p.icd10],
    meds_due_count: 1,
    unread_labs_alert: false,
    target_discharge_at: hoursAgo(-6),
    admission_source: null,
  };
}

function beds(): Row[] {
  return FACILITY_NAMES.flatMap((facility_name, f) =>
    ["101", "102", "103", "104", "105"].flatMap((room_number) =>
      ["A", "B"].map((bed_letter) => {
        const person = PEOPLE.find(
          (p) => p.facility === facility_name && p.room === `${room_number}-${bed_letter}`,
        );
        return {
          id: `bed-${f}-${room_number}-${bed_letter}`,
          facility_name,
          room_number,
          bed_letter,
          status: person ? "Occupied" : "Available",
          current_patient_mrn: person?.mrn ?? null,
          status_updated_at: hoursAgo(1),
          updated_at: hoursAgo(1),
        };
      }),
    ),
  );
}

function lab(id: string, p: Person, hours: number, over: Row): Row {
  return {
    id,
    patient_mrn: p.mrn,
    patient_name: nameOf(p),
    facility_name: p.facility,
    requested_by: "Dr. Robert Patel",
    ordered_by: "Dr. Robert Patel",
    clinical_condition: p.diagnosis,
    status: "Reported",
    result_value: null,
    results_data: null,
    collected_at: hoursAgo(hours),
    created_at: hoursAgo(hours),
    updated_at: hoursAgo(hours),
    resulted_at: null,
    ...over,
  };
}

function med(id: string, p: Person, hours: number, over: Row): Row {
  return {
    id,
    mrn: p.mrn,
    patient_mrn: p.mrn,
    patient_id: null,
    patient_name: nameOf(p),
    facility_name: p.facility,
    drug_name: over.medication_name,
    medication: null,
    dose: "500 mg",
    route: "PO",
    frequency: "Daily",
    status: "Administered",
    ordering_physician: "Dr. Robert Patel",
    verified_by: null,
    created_at: hoursAgo(hours),
    updated_at: hoursAgo(hours),
    administered_at: null,
    dispensed_at: null,
    approved_at: null,
    ...over,
  };
}

const HELD_ORDER = "11111111-0000-4000-8000-000000000001";

function invoice(n: number, mrn: string, name: string, over: Row): Row {
  return {
    id: `22222222-0000-4000-8000-00000000000${n}`,
    invoice_no: `INV-${mrn.slice(4)}-0000${n}`,
    mrn,
    patient_name: name,
    encounter_id: `enc-${mrn}`,
    facility_name: MEMORIAL,
    currency: "USD",
    primary_diagnosis_icd10: "J44.1",
    primary_diagnosis_display: "Chronic obstructive pulmonary disease with (acute) exacerbation",
    payment_origin: null,
    paid_at: null,
    discharged_at: hoursAgo(4),
    created_at: hoursAgo(4),
    ...over,
  };
}

const set = (name: string, vocabulary: string, codes: [string, string][]): Row => ({
  id: `vs-${name.toLowerCase().replace(/\W+/g, "-")}`,
  name,
  oid: `2.16.840.1.113762.1.4.1300.${name.length}`,
  system: vocabulary,
  vocabulary,
  type: "extensional",
  status: "published",
  version: "1.0",
  steward: "S.P.E.H.R.",
  author: "Test steward",
  description: `${name}, for the end-to-end tests`,
  clinical_application: "Clinical decision support",
  codes: codes.map(([code, display]) => ({ code, display, system: vocabulary })),
  intensional_rule: null,
  grouping_members: null,
  provenance: null,
  change_history: [],
  published_at: hoursAgo(200),
  created_at: hoursAgo(300),
  updated_at: hoursAgo(200),
});

const STROKE_SET = "SPEHR Ischemic Stroke";
const STROKE_ITEMS = [
  {
    code: "169069000",
    kind: "imaging",
    display: "CT head without contrast",
    priority: "STAT",
  },
  { code: "2345-7", kind: "lab", display: "Glucose", priority: "STAT" },
  { code: "6301-6", kind: "lab", display: "INR", priority: "STAT" },
  {
    code: "1191",
    kind: "med",
    display: "Aspirin once haemorrhage is excluded",
    dose: "325 mg",
    route: "PO",
    frequency: "once",
  },
  { kind: "nursing", display: "Neuro checks and NIHSS every hour" },
];
export const STROKE_LABEL = "🔴 Acute Ischaemic Stroke — stroke order set suggested";

const dependency = (consumer: string, value_set_name: string, lookup_mode: string): Row => ({
  id: `dep-${value_set_name}-${consumer}`,
  consumer,
  consumer_file: "src/lib/safety-alerts-engine.ts",
  value_set_name,
  value_set_id: `vs-${value_set_name.toLowerCase().replace(/\W+/g, "-")}`,
  lookup_mode,
  purpose: "penicillin",
  required: false,
  created_at: hoursAgo(300),
  updated_at: hoursAgo(300),
});

/** A new copy each time, so tests never share state. */
export function seed(): Tables {
  const day = 24 * HOUR;
  // 09:00 in New York, the time zone of the test browser, today and tomorrow
  const nine = Date.parse("2026-12-21T14:00:00.000Z");
  const slot = (id: string, start: number, p: Person, status: string): Row => ({
    id,
    facility_name: p.facility,
    patient_mrn: p.mrn,
    patient_name: nameOf(p),
    practitioner_name: "Dr. Robert Patel",
    service_type: "Follow-up Consultation",
    description: "Medication reconciliation and review",
    start_time: new Date(start).toISOString(),
    end_time: new Date(start + HOUR / 2).toISOString(),
    status,
    comment: null,
    fhir_id: `appt-${id}`,
    origin: "reception",
    accepted_by: null,
    created_at: hoursAgo(48),
  });
  const paid = invoice(2, DISCHARGED.mrn, DISCHARGED.name, {
    status: "balanced",
    subtotal: 1235,
    tax: 61.75,
    total: 1296.75,
    issued_at: hoursAgo(5),
    paid_at: hoursAgo(2),
    payment_origin: "patient-portal",
  });

  return {
    system_settings: [
      {
        id: 1,
        automation_enabled: true,
        auto_api_enabled: true,
        auto_doc_enabled: false,
        auto_admin_enabled: false,
        auto_it_enabled: false,
        vitals_simulation_enabled: false,
        allow_single_operator_publish: true,
        updated_at: hoursAgo(24),
      },
    ],
    patients: [
      ...PEOPLE.map(patientRow),
      {
        ...patientRow(
          { ...HYPOXIC, mrn: DISCHARGED.mrn, first: "Harriet", last: "Swinburne", room: "" },
          12,
        ),
        room: null,
        admission_time: hoursAgo(30),
        discharge_time: hoursAgo(5),
        status: "Discharged",
      },
    ],
    bed_management: beds(),
    allergies: PEOPLE.filter((p) => p.allergies).map((p) => ({
      id: `allergy-${p.mrn}`,
      mrn: p.mrn,
      substance: p.allergies!.replace(/ \(.*/, ""),
      substance_snomed: p === PENICILLIN ? "764146007" : null,
      substance_rxcui: null,
      reaction: /\((.*)\)/.exec(p.allergies!)?.[1] ?? null,
      severity: null,
      status: "active",
      created_at: hoursAgo(9),
    })),
    conditions: PEOPLE.map((p) => ({
      id: `condition-${p.mrn}`,
      mrn: p.mrn,
      patient_name: nameOf(p),
      display_text: p.diagnosis,
      category: "encounter-diagnosis",
      clinical_status: "active",
      verification_status: "confirmed",
      snomed_code: p.snomed,
      snomed_display: p.diagnosis,
      icd10_code: p.icd10,
      icd10_display: p.diagnosis,
      onset_date: hoursAgo(5),
      created_at: hoursAgo(5),
    })),
    lab_orders: [
      lab("lab-potassium", DIABETIC, 3, {
        test_type: "Potassium",
        loinc_code: "2823-3",
        loinc_display: "Potassium",
        result_value: "Potassium: 6.9 mmol/L [CRITICAL]  (Reference 3.5–5.1 mmol/L)",
        results_data: [
          { test: "Potassium", value: 6.9, unit: "mmol/L", range: "3.5–5.1", flag: "CRITICAL" },
        ],
        resulted_at: hoursAgo(2.5),
      }),
      lab("lab-glucose", DIABETIC, 6, {
        test_type: "Glucose",
        loinc_code: "2345-7",
        loinc_display: "Glucose",
        result_value: "Glucose: 188 mg/dL [H]  (Reference 70–110 mg/dL)",
        resulted_at: hoursAgo(5.5),
      }),
      lab("lab-crp", PENICILLIN, 0.4, {
        test_type: "C-Reactive Protein",
        loinc_code: "1988-5",
        loinc_display: "C reactive protein",
        status: "Ordered",
      }),
      lab("lab-lactate", HYPOXIC, 0.3, {
        test_type: "Lactate",
        loinc_code: "2524-7",
        loinc_display: "Lactate",
        status: "Processing",
      }),
    ],
    // The simulation in the browser finishes orders older than 30 minutes and invents some for a patient who has none,
    // so waiting orders are newer than that and everyone has one medicine on board.
    medication_orders: [
      ...PEOPLE.map((p) =>
        med(`med-lisinopril-${p.mrn}`, p, 1.5, {
          medication_name: "Lisinopril",
          dose: "10 mg",
          rxnorm_code: "29046",
          administered_at: hoursAgo(1),
          verified_by: "Elena Rostova, PharmD",
        }),
      ),
      med(HELD_ORDER, PENICILLIN, 0.2, {
        medication_name: "Amoxicillin",
        rxnorm_code: "723",
        status: "HELD_SAFETY_REVIEW",
        frequency: "TID",
      }),
      med("med-azithromycin", PENICILLIN, 0.3, {
        medication_name: "Azithromycin",
        rxnorm_code: "18631",
        status: "Ordered",
      }),
      med("med-metformin", DIABETIC, 7, {
        medication_name: "Metformin",
        rxnorm_code: "6809",
        administered_at: hoursAgo(6),
        verified_by: "Elena Rostova, PharmD",
      }),
      med("med-heparin", DIABETIC, 8, {
        medication_name: "Heparin",
        rxnorm_code: "5224",
        status: "REJECTED_SAFETY_ALERT",
      }),
    ],
    radiology_orders: [
      {
        id: "rad-chest",
        patient_mrn: PENICILLIN.mrn,
        patient_name: nameOf(PENICILLIN),
        facility_name: MEMORIAL,
        requested_by: "Dr. Robert Patel",
        exam_type: "Chest X-ray",
        modality: "XR",
        body_part: "Chest",
        clinical_indication: "Community-Acquired Pneumonia",
        status: "Reported",
        snomed_code: "399208008",
        snomed_display: "Plain chest X-ray",
        contrast: null,
        report_text: "Right lower lobe consolidation. No effusion.",
        impression: "Right lower lobe pneumonia.",
        ordered_at: hoursAgo(8),
        resulted_at: hoursAgo(7),
        created_at: hoursAgo(8),
        image_url: null,
        accession_no: "RAD26100001",
      },
      {
        id: "rad-abdomen",
        patient_mrn: DIABETIC.mrn,
        patient_name: nameOf(DIABETIC),
        facility_name: MEMORIAL,
        requested_by: "Dr. Robert Patel",
        exam_type: "Chest X-ray",
        modality: "XR",
        body_part: "Chest",
        clinical_indication: "Hyperglycemia",
        status: "ordered",
        snomed_code: "399208008",
        ordered_at: hoursAgo(1),
        created_at: hoursAgo(1),
        accession_no: "RAD26100002",
      },
    ],
    provider_notes: [
      {
        id: "note-1",
        patient_mrn: DIABETIC.mrn,
        author_name: "Dr. Robert Patel",
        author_role: "MD",
        note_type: "Progress Note",
        content: "Polyuria improving after insulin infusion. Repeat potassium in two hours.",
        signed_at: hoursAgo(4),
      },
    ],
    clinical_safety_alerts: [
      {
        id: "alert-amoxicillin",
        mrn: PENICILLIN.mrn,
        patient_name: nameOf(PENICILLIN),
        facility_name: MEMORIAL,
        kind: "Drug-Allergy",
        drug: "Amoxicillin",
        drug_b: null,
        allergy_name: "Penicillin",
        family: "Allergy conflict: Amoxicillin matches Penicillin",
        severity: "high",
        status: "Pending Review",
        rule_id: "rule1-drug-allergy",
        risk_score: 90,
        medication_order_id: HELD_ORDER,
        auto_resolve_at: hoursAgo(-1),
        created_at: hoursAgo(0.1),
      },
    ],
    cds_suggestions: [
      {
        id: "33333333-0000-4000-8000-000000000001",
        mrn: STROKE.mrn,
        suggestion_id: "acute-ischemic-stroke",
        label: STROKE_LABEL,
        severity: "red",
        items: [
          "CT head without contrast · STAT · SNOMED CT 169069000",
          "Glucose · STAT · LOINC 2345-7",
          "INR · STAT · LOINC 6301-6",
          "Aspirin once haemorrhage is excluded · 325 mg · PO · RxNorm 1191",
          "Neuro checks and NIHSS every hour",
        ],
        trigger_code: "422504002",
        trigger_display: "Ischemic stroke",
        fired_at: hoursAgo(1),
        dismissed: false,
        admission_key: hoursAgo(2),
        created_at: hoursAgo(1),
      },
    ],
    value_set_uses: [
      {
        id: "use-stroke",
        consumer: "CDS Order Sets",
        value_set_name: STROKE_SET,
        use_type: "order_set_suggestion",
        enabled: true,
        config: {
          order_set_id: "acute-ischemic-stroke",
          label: STROKE_LABEL,
          severity: "red",
          findings_only: false,
          items: STROKE_ITEMS,
        },
        notes: null,
        source_packet_id: null,
        created_at: hoursAgo(100),
        updated_at: hoursAgo(100),
      },
    ],
    custom_value_sets: [
      set("Penicillin Class Drugs", "RxNorm", [
        ["723", "amoxicillin"],
        ["733", "ampicillin"],
        ["7984", "penicillin V"],
      ]),
      set("Anticoagulants", "RxNorm", [
        ["5224", "heparin"],
        ["11289", "warfarin"],
      ]),
      set(STROKE_SET, "SNOMED CT", [["422504002", "Ischemic stroke (disorder)"]]),
    ],
    value_set_dependencies: [
      dependency("Safety Alerts Engine · Drug-Allergy", "Penicillin Class Drugs", "drug"),
      dependency("Safety Alerts Engine", "Anticoagulants", "by_name"),
      dependency("Safety Alerts Engine", STROKE_SET, "by_name"),
      dependency("Patient Condition Flags", STROKE_SET, "by_name"),
    ],
    fhir_invoices: [
      invoice(1, HYPOXIC.mrn, nameOf(HYPOXIC), {
        status: "issued",
        subtotal: 1437,
        tax: 71.85,
        total: 1508.85,
        issued_at: hoursAgo(4),
      }),
      paid,
    ],
    fhir_charge_items: [
      {
        id: "charge-1",
        invoice_id: "22222222-0000-4000-8000-000000000001",
        mrn: HYPOXIC.mrn,
        charge_code: "RB-101",
        code_system: "internal",
        description: "Inpatient Room & Board · General Ward (Room 102-A)",
        category: "room",
        quantity: 1.5,
        unit_price: 850,
        amount: 1275,
        currency: "USD",
        service_date: hoursAgo(10),
        created_at: hoursAgo(4),
      },
      {
        id: "charge-2",
        invoice_id: "22222222-0000-4000-8000-000000000001",
        mrn: HYPOXIC.mrn,
        charge_code: "82947",
        code_system: "CPT",
        description: "Glucose, quantitative, blood",
        category: "lab",
        quantity: 1,
        unit_price: 162,
        amount: 162,
        currency: "USD",
        service_date: hoursAgo(9),
        created_at: hoursAgo(4),
      },
    ],
    fhir_payment_notices: [
      {
        id: "payment-1",
        invoice_id: paid.id,
        mrn: DISCHARGED.mrn,
        amount: 1296.75,
        currency: "USD",
        status: "paid",
        payment_date: hoursAgo(2),
        payment_method: "MySPEHR patient portal",
        payment_origin: "patient-portal",
        payload: null,
        created_at: hoursAgo(2),
        fhir_invoices: { invoice_no: paid.invoice_no, facility_name: MEMORIAL },
      },
    ],
    fhir_appointments: [
      slot("today", nine + 10 * HOUR, DIABETIC, "booked"),
      slot("tomorrow", nine + day, HYPOXIC, "booked"),
      slot("done", nine - 2 * day, DIABETIC, "fulfilled"),
    ],
    medical_terminology: [
      ["ICD-10-CM", "J18.9", "Pneumonia, unspecified organism"],
      ["SNOMED CT", "422504002", "Ischemic stroke"],
      ["LOINC", "2345-7", "Glucose"],
      ["RxNorm", "723", "amoxicillin"],
    ].map(([code_system, code, display], i) => ({
      id: `term-${i}`,
      code_system,
      code,
      display,
      description: null,
      category: "General",
      status: "active",
      usage_count: 1,
      created_at: hoursAgo(100),
      updated_at: hoursAgo(100),
    })),
  };
}
