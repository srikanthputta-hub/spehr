/**
 * Invented rows for the accessibility and screenshot runs. No request leaves the browser: every call to the database is
 * answered here, so the same screens can be checked offline and with the same content each time.
 */
const FACILITY = "Memorial Hospital";
const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const people = [
  ["Aoife", "Byrne", 67, "Female", "Community-acquired pneumonia", "J18.9"],
  ["Marcus", "Okafor", 54, "Male", "Type 2 diabetes mellitus with hyperglycemia", "E11.65"],
  ["Lena", "Petrov", 41, "Female", "Acute appendicitis", "K35.80"],
  ["Tomas", "Rivera", 73, "Male", "Congestive heart failure", "I50.9"],
  ["Hana", "Sato", 29, "Female", "Asthma exacerbation", "J45.901"],
  ["Declan", "Moore", 82, "Male", "Sepsis, unspecified organism", "A41.9"],
  ["Ines", "Costa", 36, "Female", "Migraine without aura", "G43.009"],
  ["Peter", "Novak", 60, "Male", "Acute myocardial infarction", "I21.9"],
];

const patients = people.map(([first_name, last_name, age, gender, diagnosis, icd], i) => ({
  id: `p${i}`,
  mrn: `MRN-10${i}482`,
  first_name,
  last_name,
  name: `${first_name} ${last_name}`,
  age,
  gender,
  dob: `${2026 - age}-0${(i % 9) + 1}-14`,
  address: `${12 + i} Harbour Street`,
  status: i > 5 ? "Discharged" : "Admitted",
  admission_time: iso(180 + i * 95),
  discharge_time: i > 5 ? iso(20 + i) : null,
  created_at: iso(180 + i * 95),
  room: i > 5 ? null : `10${i + 1}-A`,
  code_status: "Full Code",
  chief_complaint: diagnosis,
  diagnosis,
  icd10_codes: [icd],
  snomed_codes: ["233604007"],
  hr: 72 + i * 6,
  bp_systolic: 118 + i * 9,
  bp_diastolic: 74 + i * 3,
  spo2: i === 5 ? 88 : 97,
  rr: 16 + i,
  temp: 98.6,
  temp_f: 98.6,
  allergies: i % 2 ? "Penicillin" : "NKDA",
  environmental_allergies: null,
  facility_name: FACILITY,
  past_medical_history: "Hypertension",
  past_surgical_history: "None",
  primary_care_physician: "Dr. Robert Patel",
  discharge_summary: null,
  updated_at: iso(30),
}));

const TESTS = ["CBC Pack", "Metabolic Panel CMP", "Arterial Blood Gas", "Troponin I"];
const lab_orders = patients.flatMap((p, i) =>
  [0, 1].map((n) => ({
    id: `l${i}${n}`,
    patient_mrn: p.mrn,
    patient_name: p.name,
    test_type: TESTS[(i + n) % 4],
    clinical_condition: p.diagnosis,
    requested_by: "Dr. Robert Patel",
    facility_name: FACILITY,
    status: n ? "Reported" : i < 4 ? "Processing" : "Reported",
    created_at: iso(150 + i * 60),
    collected_at: iso(120 + i * 60),
    resulted_at: iso(90 + i * 60),
    loinc_code: "58410-2",
    loinc_display: "CBC panel",
    result_value: i === 5 ? "WBC: 18.5 k/uL [CRITICAL]" : "WBC: 7.2 k/uL",
    results_data: null,
    source: "manual",
  })),
);
const medication_orders = patients.flatMap((p, i) =>
  ["ORDERED", "Administered", "Approved"].map((status, n) => ({
    id: `m${i}${n}`,
    mrn: p.mrn,
    patient_mrn: p.mrn,
    patient_name: p.name,
    drug_name: ["Ceftriaxone", "Metformin", "Furosemide"][n],
    medication_name: ["Ceftriaxone", "Metformin", "Furosemide"][n],
    medication: ["Ceftriaxone", "Metformin", "Furosemide"][n],
    dose: ["1 g", "500 mg", "40 mg"][n],
    route: ["IV", "PO", "PO"][n],
    frequency: ["Q24H", "BID", "Daily"][n],
    status,
    facility_name: FACILITY,
    ordered_by: "Dr. Robert Patel",
    ordering_physician: "Dr. Robert Patel",
    created_at: iso(100 + i * 40),
    approved_at: n ? iso(80 + i * 40) : null,
    administered_at: n === 1 ? iso(50 + i * 40) : null,
    verified_by: "Elena Rostova, PharmD",
  })),
);
const radiology_orders = patients.map((p, i) => ({
  id: `r${i}`,
  patient_mrn: p.mrn,
  patient_name: p.name,
  exam_type: i % 2 ? "Chest X-ray 2 views" : "CT Abdomen/Pelvis with contrast",
  modality: i % 2 ? "XR" : "CT",
  body_part: i % 2 ? "Chest" : "Abdomen",
  clinical_indication: p.diagnosis,
  status: i < 3 ? "Ordered" : "Reported",
  requested_by: "Dr. Robert Patel",
  ordered_at: iso(140 + i * 30),
  created_at: iso(140 + i * 30),
  resulted_at: i < 3 ? null : iso(60 + i * 30),
  impression: i < 3 ? null : "No acute cardiopulmonary abnormality.",
  facility_name: FACILITY,
  snomed_code: "399208008",
  snomed_display: "Plain chest X-ray",
}));
const fhir_invoices = patients.map((p, i) => ({
  id: `i${i}`,
  invoice_no: `INV-2026-00${410 + i}`,
  mrn: p.mrn,
  patient_name: p.name,
  encounter_id: `e${i}`,
  facility_name: FACILITY,
  status: i % 3 ? "issued" : "balanced",
  subtotal: 1200.5 + i * 311,
  tax: 96.25,
  total: 1296.75 + i * 311,
  currency: "USD",
  issued_at: iso(40 + i * 200),
  paid_at: null,
  payment_origin: i % 3 ? null : "patient-portal",
  primary_diagnosis_icd10: p.icd10_codes[0],
  primary_diagnosis_display: p.diagnosis,
}));
const STAFF_ROLES = ["Registered Nurse", "Attending Physician", "Clinical Pharmacist"];
const hospital_staff = people.map(([f, l], i) => ({
  id: `s${i}`,
  name: `${l} ${f}`,
  role: STAFF_ROLES[i % 3],
  facility_name: FACILITY,
  status: i === 4 ? "Suspended" : "Active",
  avatar_url: null,
  hourly_rate: 42 + i,
  assigned_patients: i,
  max_capacity: 6,
  created_at: "2025-03-04T09:00:00Z",
}));
const custom_value_sets = ["Sepsis Diagnoses", "Loop Diuretics", "Creatinine Tests", "Asthma"].map(
  (name, i) => ({
    id: `v${i}`,
    name,
    oid: `2.16.840.1.113883.3.464.${i}`,
    vocabulary: ["ICD-10-CM", "RxNorm", "LOINC", "SNOMED CT"][i],
    system: ["ICD-10-CM", "RxNorm", "LOINC", "SNOMED CT"][i],
    type: i === 2 ? "intensional" : "extensional",
    codes: Array.from({ length: 4 + i * 7 }, (_, n) => ({ code: `${n}`, display: `Code ${n}` })),
    status: "published",
    steward: "SPEHR",
    updated_at: iso(4000 * (i + 1)),
    created_at: iso(9000),
    fhir_published_at: i ? null : iso(3000),
    change_history: [],
  }),
);
const bed_management = Array.from({ length: 12 }, (_, i) => ({
  id: `b${i}`,
  facility_name: FACILITY,
  room_number: `${101 + i}`,
  bed_letter: "A",
  status: i < 6 ? "Occupied" : i === 7 ? "Cleaning" : "Available",
  current_patient_mrn: i < 6 ? patients[i].mrn : null,
  status_updated_at: iso(12),
}));
const encounter_diagnoses = patients.map((p, i) => ({
  id: `d${i}`,
  mrn: p.mrn,
  display_text: p.diagnosis,
  icd10_code: p.icd10_codes[0],
  icd10_display: p.diagnosis,
  snomed_code: "233604007",
  snomed_display: p.diagnosis,
}));

export const TABLES = {
  patients,
  lab_orders,
  medication_orders,
  radiology_orders,
  fhir_invoices,
  hospital_staff,
  custom_value_sets,
  bed_management,
  encounter_diagnoses,
  system_settings: [{ id: 1, automation_enabled: false }],
};

function applyFilters(rows, params) {
  let out = rows;
  for (const [key, value] of params) {
    if (["select", "order", "limit", "offset", "or", "and"].includes(key)) continue;
    const eq = /^eq\.(.*)$/.exec(value);
    const list = /^in\.\((.*)\)$/.exec(value);
    if (eq) out = out.filter((r) => !(key in r) || String(r[key]) === eq[1]);
    else if (list) {
      const wanted = new Set(list[1].split(",").map((s) => s.replace(/^"|"$/g, "")));
      out = out.filter((r) => !(key in r) || wanted.has(String(r[key])));
    }
  }
  const limit = Number(params.get("limit") ?? out.length);
  return out.slice(0, limit);
}

/** Answers every database call made by the page. `mode`: "ok", "hang" (never answers) or "fail" (500). */
export async function mockSupabase(page, { mode = "ok" } = {}) {
  await page.route(/supabase\.co/, async (route) => {
    const req = route.request();
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "*",
      "access-control-expose-headers": "content-range",
    };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (mode === "hang") return;
    if (mode === "fail")
      return route.fulfill({ status: 500, headers, json: { message: "database unavailable" } });
    const url = new URL(req.url());
    const table = /\/rest\/v1\/([a-z0-9_]+)$/.exec(url.pathname)?.[1];
    const rows = applyFilters(TABLES[table] ?? [], url.searchParams);
    headers["content-range"] = `0-${Math.max(rows.length - 1, 0)}/${rows.length}`;
    const single = (req.headers()["accept"] ?? "").includes("vnd.pgrst.object");
    if (req.method() === "HEAD") return route.fulfill({ status: 200, headers });
    return route.fulfill({ status: 200, headers, json: single ? (rows[0] ?? null) : rows });
  });
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1|[^/]*supabase\.co)/, (r) => r.abort());
}
