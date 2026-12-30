import { CITY, FACILITY_NAMES, MEMORIAL, hoursAgo, type Row, type Tables } from "./data";

const staff = (
  n: number,
  name: string,
  role: string,
  facility_name: string,
  status = "Active",
) => ({
  id: `33333333-0000-4000-8000-00000000000${n}`,
  name,
  role,
  facility_name,
  status,
  avatar_url: null,
  created_at: hoursAgo(900),
});

const permission = (target_role: string, feature_key: string, feature_name: string): Row => ({
  id: `permission-${target_role}-${feature_key}`,
  target_role,
  feature_key,
  feature_name,
  facility_name: null,
  is_active: true,
});

const packet = (n: number, title: string, over: Row): Row => ({
  id: `44444444-0000-4000-8000-${String(n).padStart(12, "0")}`,
  slug: title.toLowerCase().replace(/\W+/g, "-"),
  request_id: null,
  source: "requirement",
  status: "ready_to_author",
  priority: "high",
  patient_impact: 12,
  title,
  consumer: "Patient Condition Flags",
  consumer_ref: {
    dependency_names: [title],
    dependency_ids: [`dep-${n}`],
    files: ["src/lib/condition-flags.ts"],
  },
  purpose: {
    clinical_focus: `Patients with ${title.toLowerCase()} on the problem list.`,
    data_element_scope: "Conditions recorded in the hospital record.",
    inclusion_criteria: "Every disorder concept a clinician would record for this diagnosis.",
    exclusion_criteria: "Family history, suspected and ruled-out conditions.",
  },
  code_system: "SNOMED CT",
  code_system_version: "SNOMED CT US 20260301",
  definition_type: "extensional",
  grouping_oids: [],
  codes: [
    { code: "84114007", display: "Heart failure (disorder)", validated: true },
    { code: "42343007", display: "Congestive heart failure (disorder)", validated: true },
    { code: "85232009", display: "Left heart failure (disorder)", validated: true },
  ],
  excluded_codes: [
    { code: "161505003", display: "History of heart failure", reason: "History, not a disorder" },
  ],
  unverified_codes: [],
  reuse_candidates: [],
  clinical_questions: [],
  entry_checklist: ["Create a value set.", "Enter the codes.", "Submit it."],
  vsac_oid: null,
  vsac_version: null,
  vsac_steward: null,
  authored_by: null,
  authored_at: null,
  custom_value_set_id: null,
  bound_dependency_ids: [],
  notes: null,
  version: 1,
  review_due_at: null,
  verification_status: "passed",
  verification: { checked_at: hoursAgo(20), errors: [], warnings: [] },
  verified_at: hoursAgo(20),
  created_at: hoursAgo(60 + n),
  updated_at: hoursAgo(20),
  ...over,
});

const alert = (n: number, over: Row): Row => ({
  id: `55555555-0000-4000-8000-00000000000${n}`,
  mrn: "MRN-100002",
  patient_name: "Tobias Fenwick",
  facility_name: MEMORIAL,
  kind: "Drug-Allergy",
  drug: "Amoxicillin",
  drug_b: null,
  allergy_name: "Penicillin",
  family:
    "Penicillin-class drug ordered for a patient with a penicillin allergy · Value Sets: Penicillin Class Drugs, Penicillin Allergens",
  severity: "high",
  status: "Pending Review",
  decided_by: null,
  decided_at: null,
  rationale: null,
  risk_score: 92,
  medication_order_id: null,
  // Late enough that no test meets the automatic decision by accident.
  auto_resolve_at: hoursAgo(-1),
  created_at: hoursAgo(0.01 * n),
  ...over,
});

/** What the administration screens list, for the tests and pictures about them. Everyone is invented. */
export function addAdminData(t: Tables): void {
  t.hospital_staff = [
    staff(1, "Dr. Robert Patel", "MD", MEMORIAL),
    staff(2, "Dr. Hannah Weiss", "MD", CITY),
    staff(3, "Lena Ortiz", "RN", MEMORIAL),
    staff(4, "Samuel Reed", "RN", FACILITY_NAMES[1]),
    staff(5, "Joan Whitaker", "Reception", MEMORIAL),
    staff(6, "Peter Novak", "Finance", FACILITY_NAMES[3]),
    staff(7, "Mei Tanaka", "EHR", FACILITY_NAMES[4]),
    staff(8, "Owen Clarke", "RN", CITY, "Suspended"),
  ];
  t.role_permissions = [
    permission("RN", "vitals_entry", "Vitals entry"),
    permission("RN", "discharge_authority", "Discharge patients"),
    permission("MD", "order_entry", "Order entry"),
  ];
  // Admitted a moment ago, so that their coding still waits for review.
  t.patients = t.patients.map((p) =>
    ["MRN-100002", "MRN-100003"].includes(String(p.mrn))
      ? { ...p, admission_time: hoursAgo(0.01) }
      : p,
  );
  t.nlp_audit_logs = [
    [
      "MRN-100001",
      "Sudden left-sided weakness and slurred speech",
      "422504002",
      "Ischemic stroke",
      "I63.9",
      "Cerebral infarction, unspecified",
    ],
    [
      "MRN-100002",
      "Productive cough and fever for three days",
      "385093006",
      "Community acquired pneumonia",
      "J18.9",
      "Pneumonia, unspecified organism",
    ],
    [
      "MRN-100003",
      "Worsening shortness of breath",
      "195951007",
      "Acute exacerbation of chronic obstructive airways disease",
      "J44.1",
      "COPD with acute exacerbation",
    ],
  ].map(([patient_mrn, raw_text, snomed_code, snomed_display, icd10_code, icd10_display], n) => ({
    id: `66666666-0000-4000-8000-00000000000${n}`,
    patient_mrn,
    raw_text,
    extraction_mapping: {
      streams: {
        a: { source: "chief_complaint", status: "coded", count: 1 },
        b: { source: "pmh", status: "partial", count: 1 },
        c: { source: "medication_orders", status: "coded", count: 1 },
        d: { source: "allergies", status: "coded", count: 0 },
        e: { source: "vitals", status: "coded", count: 5 },
        f: { source: "lab_results", status: "failed", count: 0 },
      },
      validation: { a: "passed", b: "needs_review" },
    },
    standardized_output: {
      stream_a: [{ snomed_code, snomed_display, icd10_code, icd10_display, validated: true }],
      stream_b: [
        {
          snomed_code: "38341003",
          snomed_display: "Hypertensive disorder",
          validated: false,
          validation_reason: "Not in SPEHR Chronic Conditions",
        },
      ],
      stream_c: [{ rxnorm_code: "29046", rxnorm_display: "lisinopril", validated: true }],
      stream_e: { heart_rate: "8867-4", spo2: "59408-5" },
    },
    confidence_score: [0.94, 0.88, 0.71][n],
    status: ["approved", "pending", "needs_review"][n],
    approved_by: n === 0 ? "human" : null,
    created_at: hoursAgo(0.01 * (n + 1)),
    updated_at: hoursAgo(0.01 * (n + 1)),
  }));
  t.clinical_safety_alerts = [
    ...(t.clinical_safety_alerts ?? []),
    alert(1, {}),
    alert(2, {
      mrn: "MRN-200002",
      patient_name: "Walter Brandvold",
      facility_name: CITY,
      kind: "Drug-Drug",
      drug: "Warfarin",
      drug_b: "Ibuprofen",
      allergy_name: null,
      family: "Bleeding risk · Value Sets: Anticoagulants, NSAIDs",
      risk_score: 64,
    }),
  ];
  t.cds_overrides = [
    {
      id: "77777777-0000-4000-8000-000000000001",
      created_at: hoursAgo(3),
      fired_at: hoursAgo(3.1),
      mrn: "MRN-100003",
      patient_name: "Ines Calloway",
      facility_name: MEMORIAL,
      alert_type: "Drug-Drug",
      severity: "high",
      drug_name: "Heparin",
      drug_rxnorm: "5224",
      condition_name: null,
      condition_snomed: null,
      reason:
        "Overridden by Dr. Robert Patel, risk score 45. Short course, platelets checked daily. · Value Sets: Anticoagulants",
      physician_name: "Dr. Robert Patel",
      physician_id: null,
      decision: "Overridden",
      risk_score: 45,
    },
  ];
  t.vsac_authoring_packets = [
    packet(1, "Heart Failure Conditions", {}),
    packet(2, "Chronic Kidney Disease Conditions", { patient_impact: 7, priority: "medium" }),
    packet(3, "Opioid Medications", {
      status: "authoring_in_vsac",
      code_system: "RxNorm",
      authored_by: "Claude in Chrome",
      authored_at: hoursAgo(5),
      vsac_oid: "2.16.840.1.113762.1.4.1300.77",
    }),
    packet(4, "COPD Conditions", {
      status: "bound",
      authored_by: "SPEHR Author",
      authored_at: hoursAgo(70),
      vsac_oid: "2.16.840.1.113762.1.4.1300.78",
      vsac_version: "20261215",
      vsac_steward: "S.P.E.H.R.",
    }),
  ];
  t.value_set_audit_findings = [
    {
      id: "88888888-0000-4000-8000-000000000001",
      kind: "unbound_matches_data",
      value_set_name: "Loop Diuretics",
      headline: "Loop Diuretics is published but no screen uses it",
      detail: "The set holds 4 RxNorm codes. No consumer looks it up.",
      suggested_action: "Bind it to the medication safety check, or retire it.",
      evidence: {},
      source: "weekly audit",
      priority: 50,
      status: "open",
    },
  ];
  t.terminology_requests = [
    {
      id: "99999999-0000-4000-8000-000000000001",
      request_type: "deprecate",
      status: "pending",
      requested_name: "Anticoagulants",
      justification: "A newer set holds the same drugs.",
      target_value_set_id: "vs-anticoagulants",
      created_at: hoursAgo(30),
    },
  ];
  const term = (code_system: string, code: string, display: string, category: string): Row => ({
    id: `term-${code}`,
    code_system,
    code,
    display,
    category,
    description: null,
    status: "active",
  });
  t.medical_terminology = [
    term("ICD-10", "I63.9", "Cerebral infarction, unspecified", "Neurology"),
    term("ICD-10", "J18.9", "Pneumonia, unspecified organism", "Respiratory"),
    term("ICD-10", "J44.1", "COPD with acute exacerbation", "Respiratory"),
    term("ICD-10", "E11.65", "Type 2 diabetes with hyperglycemia", "Endocrine"),
    term("SNOMED CT", "422504002", "Ischemic stroke", "Neurology"),
    term("SNOMED CT", "385093006", "Community acquired pneumonia", "Respiratory"),
    term("LOINC", "2345-7", "Glucose, blood", "Chemistry"),
    term("LOINC", "2823-3", "Potassium, blood", "Chemistry"),
    term("RxNorm", "723", "Amoxicillin", "Antibiotics"),
    term("RxNorm", "5224", "Heparin", "Anticoagulants"),
    term("VSAC", "2.16.840.1.113762.1.4.1300.22", "Penicillin Class Drugs", "Value set"),
  ];
}
