/**
 * Admission Intake Record
 * -----------------------
 * Structured case-history data captured by the redesigned Admit modal.
 * Persisted to localStorage keyed by MRN so the patient chart can render
 * a true hospital-style admission history without requiring a schema
 * migration. Mirrors the linguistic structure of a real EHR intake form
 * (Demographics, CC, HPI, PMH/PSH, Allergies/Meds, Family Hx).
 */
import { ALL_STAFF } from "@/lib/medical-staff";
import { allergyStatus } from "@/lib/allergies";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import {
  ageFromDob,
  dobForAge,
  familyHistoryItems,
  familyHistoryOptions,
  FEMALE_NAMES,
  hospitalizationOptions,
  MALE_NAMES,
  plausibleConditions,
  sexForFirstName,
  surgeryOptions,
} from "@/lib/synthetic-person";

export const CHRONIC_OPTIONS = [
  "Hypertension",
  "Type 2 Diabetes",
  "Type 1 Diabetes",
  "Asthma",
  "COPD",
  "Coronary Artery Disease",
  "Heart Failure",
  "CKD",
  "Stroke/TIA",
  "Atrial Fibrillation",
  "Hyperlipidemia",
  "Hypothyroidism",
  "Depression",
  "Anxiety",
  "GERD",
] as const;

export const CHARACTER_OPTIONS = [
  "Sharp",
  "Dull",
  "Throbbing",
  "Burning",
  "Crushing",
  "Aching",
  "Stabbing",
  "Pressure",
  "Cramping",
] as const;

export const FAMILY_OPTIONS = [
  "Hypertension",
  "Diabetes",
  "Heart Attack",
  "Stroke",
  "Cancer",
  "Hereditary Disorder",
  "Mental Illness",
] as const;

export const ENV_ALLERGY_OPTIONS = [
  "Latex",
  "Iodine",
  "Contrast Dye",
  "Peanuts",
  "Tree Nuts",
  "Shellfish",
  "Eggs",
  "Dairy",
  "Pollen",
  "Bee Sting",
] as const;

export const RELATIONSHIP_OPTIONS = [
  "Spouse",
  "Parent",
  "Child",
  "Sibling",
  "Friend",
  "Partner",
  "Guardian",
  "Other",
] as const;

export const SEX_OPTIONS = ["Male", "Female", "Intersex"] as const;
export const GENDER_IDENTITY_OPTIONS = [
  "Man",
  "Woman",
  "Non-binary",
  "Transgender Man",
  "Transgender Woman",
  "Prefer not to say",
] as const;

export const DURATION_OPTIONS = ["Constant", "Intermittent", "Episodic", "Progressive"] as const;

export interface CodedConcept {
  code: string;
  display: string;
  system: string;
}
export interface IntakeAllergy {
  name: string;
  reaction: string;
  code?: CodedConcept;
}
export interface IntakeMed {
  name: string;
  dose: string;
  freq: string;
  code?: CodedConcept;
}

export interface IntakeRecord {
  // Section 1 — Demographics
  firstName: string;
  lastName: string;
  dob: string; // YYYY-MM-DD
  age: number;
  sex: (typeof SEX_OPTIONS)[number] | "";
  genderIdentity: (typeof GENDER_IDENTITY_OPTIONS)[number] | "";
  address: string;
  phone: string;
  occupation: string;
  emergencyName: string;
  emergencyRelationship: (typeof RELATIONSHIP_OPTIONS)[number] | "";
  emergencyPhone: string;
  insuranceProvider: string;
  insurancePolicy: string;
  pcp: string;
  guarantor: string;

  // Section 2 — Chief Complaint
  chiefComplaint: string;
  chiefComplaintCode?: CodedConcept;

  // Section 3 — HPI
  hpiOnset: string;
  hpiLocation: string;
  hpiDuration: (typeof DURATION_OPTIONS)[number] | "";
  hpiCharacter: string[];
  hpiAggravating: string;
  hpiAlleviating: string;
  /** 0 to 10; null when nobody asked. */
  hpiSeverity: number | null;

  // Section 4 — PMH/PSH
  chronicIllnesses: string[];
  chronicIllnessCodes?: CodedConcept[];
  priorSurgeries: string;
  pastHospitalizations: string;

  // Section 5 — Allergies & Current Meds
  drugAllergies: IntakeAllergy[];
  /** Asked, and there are none. An empty list alone only means that nothing was entered. */
  noDrugAllergies?: boolean;
  envAllergies: string[];
  currentMeds: IntakeMed[];

  // Section 6 — Family Hx
  familyConditions: string[];
  familyNotes: string;

  // NLP narrative (mirrors Smart Intake box)
  narrative: string;

  // Internal — set on admit
  mrn?: string;
  capturedAt?: string;
}

export function blankIntake(): IntakeRecord {
  return {
    firstName: "",
    lastName: "",
    dob: "",
    age: 0,
    sex: "",
    genderIdentity: "",
    address: "",
    phone: "",
    occupation: "",
    emergencyName: "",
    emergencyRelationship: "",
    emergencyPhone: "",
    insuranceProvider: "",
    insurancePolicy: "",
    pcp: "",
    guarantor: "",
    chiefComplaint: "",
    hpiOnset: "",
    hpiLocation: "",
    hpiDuration: "",
    hpiCharacter: [],
    hpiAggravating: "",
    hpiAlleviating: "",
    hpiSeverity: null,
    chronicIllnesses: [],
    priorSurgeries: "",
    pastHospitalizations: "",
    drugAllergies: [],
    envAllergies: [],
    currentMeds: [],
    familyConditions: [],
    familyNotes: "",
    narrative: "",
  };
}

/* --------------------------- persistence ------------------------------- */
const KEY = (mrn: string) => `spehr.intake.${mrn}`;

export function saveIntake(mrn: string, rec: IntakeRecord): void {
  if (typeof window === "undefined" || !mrn) return;
  const payload: IntakeRecord = { ...rec, mrn, capturedAt: new Date().toISOString() };
  try {
    window.localStorage.setItem(KEY(mrn), JSON.stringify(payload));
  } catch {
    /* quota */
  }
}

export function loadIntake(mrn: string): IntakeRecord | null {
  if (typeof window === "undefined" || !mrn) return null;
  try {
    const raw = window.localStorage.getItem(KEY(mrn));
    return raw ? (JSON.parse(raw) as IntakeRecord) : null;
  } catch {
    return null;
  }
}

/* --------------------------- auto-fill --------------------------------- */
const LAST_NAMES = [
  "Smith",
  "Johnson",
  "Williams",
  "Brown",
  "Jones",
  "Garcia",
  "Miller",
  "Davis",
  "Rodriguez",
  "Martinez",
  "Hernandez",
  "Lopez",
  "Wilson",
  "Anderson",
  "Thomas",
  "Taylor",
];
const STREETS = [
  "Oak St",
  "Maple Ave",
  "Cedar Ln",
  "Pine Rd",
  "Elm Ct",
  "Birch Way",
  "Sunset Blvd",
  "Lakeview Dr",
];
const CITIES = [
  "Springfield",
  "Riverton",
  "Lakewood",
  "Fairview",
  "Madison",
  "Georgetown",
  "Salem",
  "Bristol",
];
const OCCUPATIONS = [
  "Teacher",
  "Construction Worker",
  "Software Engineer",
  "Retired",
  "Nurse",
  "Driver",
  "Accountant",
  "Chef",
  "Electrician",
  "Sales Manager",
  "Farmer",
  "Mechanic",
];
const INSURERS = [
  "Blue Cross Blue Shield",
  "Aetna",
  "UnitedHealthcare",
  "Cigna",
  "Humana",
  "Kaiser Permanente",
  "Medicare",
  "Medicaid",
];
// Primary-care physicians of the network (family and hospital medicine), from the medical staff roster.
const PCPS = ALL_STAFF.filter(
  (s) =>
    s.role === "physician" &&
    (s.specialty === "Family Medicine" || s.specialty === "Hospital Medicine"),
).map((s) => s.name);

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}
function pickN<T>(arr: readonly T[], n: number): T[] {
  const copy = [...arr];
  const out: T[] = [];
  for (let i = 0; i < n && copy.length; i++)
    out.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0]);
  return out;
}
function rngInt(lo: number, hi: number) {
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}
/** Generate a plausible intake record. Optional seed nudges the chief
 *  complaint + HPI toward a specific presentation. */
export function autoFillIntake(seed?: Partial<IntakeRecord>): IntakeRecord {
  const fromDob = seed?.dob ? ageFromDob(seed.dob) : null;
  const age = fromDob ?? (seed?.age && seed.age > 0 ? seed.age : rngInt(28, 84));
  // Whatever was typed wins: a chosen sex, then the sex the typed first name is used for, then chance.
  const sex =
    seed?.sex || sexForFirstName(seed?.firstName) || (Math.random() < 0.5 ? "Male" : "Female");
  const namePool = sex === "Female" ? FEMALE_NAMES : MALE_NAMES;
  const first = seed?.firstName || pick(namePool);
  const last = seed?.lastName || pick(LAST_NAMES);
  const cc =
    seed?.chiefComplaint?.trim() ||
    pick([
      "Severe chest pain for the last two hours",
      "Shortness of breath since yesterday evening",
      "Sudden onset right-sided weakness",
      "Severe abdominal pain, started this morning",
      "Persistent fever and productive cough for 4 days",
    ]);
  const ccLower = cc.toLowerCase();
  const chronicGuess: string[] = [];
  if (/chest|cardiac|hf|chf/.test(ccLower))
    chronicGuess.push("Hypertension", "Coronary Artery Disease", "Hyperlipidemia");
  if (/breath|sob|copd|asthma/.test(ccLower)) chronicGuess.push("COPD", "Hypertension");
  if (/abdom|stomach|belly/.test(ccLower)) chronicGuess.push("GERD", "Type 2 Diabetes");
  if (/stroke|weakness|tia/.test(ccLower)) chronicGuess.push("Hypertension", "Atrial Fibrillation");
  if (chronicGuess.length === 0) chronicGuess.push(...pickN(CHRONIC_OPTIONS, 2));
  const chronic = plausibleConditions(Array.from(new Set(chronicGuess)), age).slice(0, 4);
  const history = { age, chronic, complaint: cc };
  const allergic = Math.random() < 0.7;
  const family = pick(familyHistoryOptions(age));
  const relationship = pick(
    age < 40
      ? (["Spouse", "Parent", "Sibling"] as const)
      : (["Spouse", "Child", "Sibling"] as const),
  );

  const medSeeds: IntakeMed[] = [];
  if (chronic.includes("Hypertension"))
    medSeeds.push({ name: "Lisinopril", dose: "10 mg", freq: "PO Daily" });
  if (chronic.includes("Type 2 Diabetes"))
    medSeeds.push({ name: "Metformin", dose: "500 mg", freq: "PO BID" });
  if (chronic.includes("Hyperlipidemia"))
    medSeeds.push({ name: "Atorvastatin", dose: "40 mg", freq: "PO QHS" });
  if (chronic.includes("Coronary Artery Disease"))
    medSeeds.push({ name: "Aspirin", dose: "81 mg", freq: "PO Daily" });
  if (chronic.includes("Atrial Fibrillation"))
    medSeeds.push({ name: "Apixaban", dose: "5 mg", freq: "PO BID" });
  if (chronic.includes("GERD"))
    medSeeds.push({ name: "Omeprazole", dose: "20 mg", freq: "PO Daily" });
  if (medSeeds.length === 0)
    medSeeds.push({ name: "Multivitamin", dose: "1 tab", freq: "PO Daily" });

  return {
    firstName: first,
    lastName: last,
    dob: fromDob != null && seed?.dob ? seed.dob : dobForAge(age, `${first}|${last}|${age}`),
    age,
    sex,
    genderIdentity: sex === "Male" ? "Man" : sex === "Female" ? "Woman" : "Prefer not to say",
    address: `${rngInt(100, 9999)} ${pick(STREETS)}, ${pick(CITIES)}`,
    phone: `(${rngInt(200, 999)}) ${rngInt(200, 999)}-${rngInt(1000, 9999)}`,
    occupation: age >= 67 ? "Retired" : pick(OCCUPATIONS.filter((o) => o !== "Retired")),
    emergencyName: `${pick([...MALE_NAMES, ...FEMALE_NAMES].filter((n) => n !== first))} ${last}`,
    emergencyRelationship: relationship,
    emergencyPhone: `(${rngInt(200, 999)}) ${rngInt(200, 999)}-${rngInt(1000, 9999)}`,
    insuranceProvider: age >= 65 ? "Medicare" : pick(INSURERS.filter((i) => i !== "Medicare")),
    insurancePolicy: `POL-${rngInt(100000, 999999)}`,
    pcp: pick(PCPS),
    guarantor: "Self",
    chiefComplaint: cc,
    hpiOnset: `${rngInt(1, 12)} hours ago`,
    hpiLocation: /chest/.test(ccLower)
      ? "Substernal, radiates to left arm"
      : /abdom/.test(ccLower)
        ? "Right lower quadrant"
        : /breath/.test(ccLower)
          ? "Diffuse, worse on exertion"
          : /weakness/.test(ccLower)
            ? "Right upper and lower extremity"
            : "Generalized",
    hpiDuration: pick(DURATION_OPTIONS) as IntakeRecord["hpiDuration"],
    hpiCharacter: pickN(CHARACTER_OPTIONS, 2) as unknown as string[],
    hpiAggravating: pick(["Exertion", "Movement", "Deep breathing", "Eating", "Lying flat"]),
    hpiAlleviating: pick(["Rest", "Nitroglycerin", "Antacids", "Sitting upright", "NSAIDs"]),
    hpiSeverity: rngInt(5, 9),
    chronicIllnesses: chronic,
    priorSurgeries: pick(surgeryOptions(history)),
    pastHospitalizations: pick(hospitalizationOptions(history)),
    // The simulated patient was asked: an allergy, or none known.
    drugAllergies: allergic
      ? [
          {
            name: pick(["Penicillin", "Sulfa", "Codeine", "Morphine", "Cefazolin"]),
            reaction: pick(["Hives", "Rash", "Anaphylaxis", "Nausea", "Swelling"]),
          },
        ]
      : [],
    noDrugAllergies: !allergic,
    envAllergies: pickN(ENV_ALLERGY_OPTIONS, rngInt(0, 2)) as unknown as string[],
    currentMeds: medSeeds,
    familyConditions: family.conditions,
    familyNotes: family.notes,
    narrative: seed?.narrative || "",
  };
}

/**
 * The drug allergies as text: the list, "NKDA" when somebody asked and there are none, null when nobody asked. This is
 * what `patients.allergies` holds; a missing value there reads "Not recorded".
 */
export function intakeDrugAllergies(
  rec: Pick<IntakeRecord, "drugAllergies" | "noDrugAllergies">,
): string | null {
  const listed = (rec.drugAllergies ?? [])
    .filter((a) => a.name?.trim())
    .map((a) => (a.reaction?.trim() ? `${a.name.trim()} (${a.reaction.trim()})` : a.name.trim()));
  if (listed.length > 0) return listed.join("; ");
  return rec.noDrugAllergies ? "NKDA" : null;
}

/** The chart columns an intake record can be rebuilt from. */
export interface IntakePatientRow {
  mrn: string;
  first_name?: string | null;
  last_name?: string | null;
  age?: number | null;
  dob?: string | null;
  gender?: string | null;
  biological_sex?: string | null;
  phone?: string | null;
  address?: string | null;
  occupation?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_relationship?: string | null;
  emergency_contact_phone?: string | null;
  insurance_provider?: string | null;
  insurance_policy_number?: string | null;
  primary_care_physician?: string | null;
  guarantor?: string | null;
  chief_complaint?: string | null;
  hpi_onset?: string | null;
  hpi_location?: string | null;
  hpi_duration?: string | null;
  hpi_character?: string | null;
  hpi_aggravating_factors?: string | null;
  hpi_alleviating_factors?: string | null;
  hpi_severity?: string | number | null;
  past_medical_history?: string | null;
  past_surgical_history?: string | null;
  past_hospitalizations?: string | null;
  allergies?: string | null;
  environmental_allergies?: string | null;
  current_medications?: string | null;
  family_history?: string | null;
}

const oneOf = <T extends string>(options: readonly T[], v: string | null | undefined): T | "" =>
  options.find((o) => o.toLowerCase() === (v ?? "").trim().toLowerCase()) ?? "";
const listOf = (v: string | null | undefined, sep = /[;,]/) =>
  (v ?? "")
    .split(sep)
    .map((s) => s.trim())
    .filter((s) => s && !/^(none reported|none|nkda)$/i.test(s));
/** "7/10" as 7; null when nothing was recorded. */
const severityOf = (v: string | number | null | undefined): number | null => {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isNaN(n) ? null : n;
};

/**
 * The intake record of a patient who is already on the chart (automatic admissions). It repeats what the chart says,
 * so the case history can never show another sex, date of birth or allergy than the patient's own record.
 */
export function intakeFromPatientRow(p: IntakePatientRow): IntakeRecord {
  const sex = oneOf(SEX_OPTIONS, p.biological_sex) || oneOf(SEX_OPTIONS, p.gender);
  return {
    ...blankIntake(),
    firstName: p.first_name ?? "",
    lastName: p.last_name ?? "",
    dob: p.dob ?? "",
    age: p.age ?? 0,
    sex,
    genderIdentity: sex === "Male" ? "Man" : sex === "Female" ? "Woman" : "",
    phone: p.phone ?? "",
    address: p.address ?? "",
    occupation: p.occupation ?? "",
    emergencyName: p.emergency_contact_name ?? "",
    emergencyRelationship: oneOf(RELATIONSHIP_OPTIONS, p.emergency_contact_relationship),
    emergencyPhone: p.emergency_contact_phone ?? "",
    insuranceProvider: p.insurance_provider ?? "",
    insurancePolicy: p.insurance_policy_number ?? "",
    pcp: p.primary_care_physician ?? "",
    guarantor: p.guarantor ?? "",
    chiefComplaint: presentingComplaint(p.chief_complaint),
    hpiOnset: p.hpi_onset ?? "",
    hpiLocation: p.hpi_location ?? "",
    hpiDuration: oneOf(DURATION_OPTIONS, p.hpi_duration),
    hpiCharacter: listOf(p.hpi_character),
    hpiAggravating: p.hpi_aggravating_factors ?? "",
    hpiAlleviating: p.hpi_alleviating_factors ?? "",
    hpiSeverity: severityOf(p.hpi_severity),
    chronicIllnesses: listOf(p.past_medical_history),
    priorSurgeries: p.past_surgical_history ?? "",
    pastHospitalizations: p.past_hospitalizations ?? "",
    noDrugAllergies: allergyStatus(p, []).state === "none",
    drugAllergies: listOf(p.allergies, /;/).map((a) => {
      const m = a.match(/^(.*?)\s*\(([^)]+)\)$/);
      return { name: m ? m[1] : a, reaction: m ? m[2] : "" };
    }),
    envAllergies: listOf(p.environmental_allergies),
    currentMeds: listOf(p.current_medications, /;/).map((name) => ({ name, dose: "", freq: "" })),
    familyNotes: familyHistoryItems(p.family_history).join(". "),
  };
}

/**
 * The saved intake record, only when it is about the patient on the chart. Earlier automatic admissions saved a
 * randomly generated record with another sex and date of birth under the same MRN; those are ignored.
 */
export function loadIntakeFor(p: {
  mrn: string;
  dob?: string | null;
  gender?: string | null;
}): IntakeRecord | null {
  const rec = loadIntake(p.mrn);
  if (!rec) return null;
  const sexDiffers =
    !!rec.sex &&
    /^(male|female)$/i.test(p.gender ?? "") &&
    rec.sex.toLowerCase() !== p.gender?.toLowerCase();
  const dobDiffers = !!rec.dob && !!p.dob && rec.dob !== p.dob;
  return sexDiffers || dobDiffers ? null : rec;
}

/* ------------------- SOAP-formatted text rendering --------------------- */
export function intakeToSoap(rec: IntakeRecord): string {
  const lines: string[] = [];
  lines.push("=== S.P.E.H.R. ADMISSION INTAKE (SOAP) ===");
  lines.push("");
  lines.push("S — SUBJECTIVE");
  lines.push(`  CC: ${rec.chiefComplaint || "—"}`);
  lines.push(
    `  HPI: Onset ${rec.hpiOnset || "—"}; Location ${rec.hpiLocation || "—"}; ${rec.hpiDuration || "—"}; Character ${rec.hpiCharacter.join("/") || "—"}; Severity ${rec.hpiSeverity == null ? "not recorded" : `${rec.hpiSeverity}/10`}. Worse with ${rec.hpiAggravating || "—"}; better with ${rec.hpiAlleviating || "—"}.`,
  );
  if (rec.narrative) lines.push(`  Narrative: ${rec.narrative}`);
  lines.push("");
  lines.push("O — OBJECTIVE");
  lines.push(
    `  Demographics: ${rec.firstName} ${rec.lastName}, ${rec.age}${(rec.sex || "?")[0]}, DOB ${rec.dob || "—"}.`,
  );
  lines.push(`  PMH: ${rec.chronicIllnesses.join(", ") || "Not recorded"}.`);
  lines.push(`  PSH: ${rec.priorSurgeries || "—"}.`);
  lines.push(
    `  Allergies: ${intakeDrugAllergies(rec) ?? "Not recorded"}${rec.envAllergies.length ? `; env: ${rec.envAllergies.join(", ")}` : ""}.`,
  );
  lines.push(
    `  Current Meds: ${rec.currentMeds.map((m) => `${m.name} ${m.dose} ${m.freq}`).join("; ") || "Not recorded"}.`,
  );
  lines.push(
    `  Family Hx: ${[rec.familyConditions.join(", "), rec.familyNotes].filter(Boolean).join(". ") || "Not recorded"}.`,
  );
  lines.push("");
  lines.push("A — ASSESSMENT");
  lines.push(`  Working dx: ${rec.chiefComplaint || "—"}.`);
  lines.push("");
  lines.push("P — PLAN");
  lines.push("  Admit, monitor vitals, initiate workup per protocol. See orders.");
  return lines.join("\n");
}
