/**
 * Test and screenshot data for the phase 2 pages; see fixtures.ts. Counts per facility, rule, flag and charge come
 * from the approved mockup (live network, 21 Dec 2026, 22:33 UTC). Which hour, department and payer each one falls on
 * is illustrative: they are dealt out over that facility's admissions. The value set library is the live one of
 * 22 Dec 2026, 09:36 UTC. Not imported by the app.
 */
import { fixtureFlow, fixtureNow } from "./fixtures";
import type {
  Flag,
  OrderRow,
  OrdersCube,
  QualityCube,
  QualityEvent,
  RevenueCube,
  TerminologyData,
} from "./insights";
import { FLAGS } from "./insights";
import type { FlowRow } from "./selectors";
import { FACILITIES } from "./tokens";

const AS_OF = fixtureNow.as_of;
/** Alerts, suggestions, labs and vitals began here. */
const SINCE = "2026-12-21T20:10:44.000Z";
const NAMES = FACILITIES.map((f) => f.name); // Memorial, City General, St. Jude, County, Srik

/** Deals `n` events over a facility's admissions, newest first. Labs and alerts only reach back to 20:10. */
function deal(fac: string, n: number, maxHour: number, offset = 0): FlowRow[] {
  const pool = fixtureFlow.rows
    .filter((r) => r.fac === fac && r.adm && r.h <= maxHour)
    .sort((a, b) => a.h - b.h || a.dept.localeCompare(b.dept) || a.payer.localeCompare(b.payer));
  return Array.from({ length: n }, (_, i) => pool[(i * 3 + offset) % pool.length]);
}

/** type, key, per facility */
const EVENTS: [QualityEvent["t"], string, number[]][] = [
  ["alert", "rule3-high-acuity", [9, 6, 0, 3, 1]],
  ["alert", "rule1-drug-allergy", [1, 3, 2, 2, 2]],
  ["alert", "rule5-stroke-signs", [3, 4, 0, 0, 3]],
  ["alert", "rule2-anticoag-bleed", [9, 0, 0, 0, 1]],
  ["alert", "rule16-anticoagulant-acute-stroke", [3, 2, 0, 0, 1]],
  ["alert", "rule6-acute-confusion", [2, 0, 0, 1, 0]],
  ["alert", "rule4-sepsis", [2, 0, 0, 1, 0]],
  ["alert", "rule14-duplicate-anticoagulant", [0, 1, 0, 0, 0]],
  ["cds", "acs", [1, 9, 1, 4, 1]],
  ["cds", "infection-workup", [2, 0, 3, 4, 2]],
  ["cds", "acute-ischemic-stroke", [3, 2, 0, 0, 1]],
  ["cds", "care-gap:anticoagulation-af", [1, 3, 0, 0, 1]],
  ["cds", "sepsis-bundle", [2, 0, 0, 1, 0]],
  ["critical", "Potassium", [2, 6, 1, 0, 1]],
  ["stopped", "medication", [7, 3, 1, 1, 2]],
];
/** Value set, admitted patients. */
const COHORTS: [string, number][] = [
  ["Hypertension", 58],
  ["SPEHR Hyperlipidemia", 23],
  ["High Acuity ED Presentations", 22],
  ["Type 2 diabetes mellitus", 19],
  ["Chest pain", 17],
  ["Atrial Fibrillation", 11],
  ["Fever", 11],
  ["COPD", 9],
  ["Coronary arteriosclerosis", 9],
  ["SPEHR Community Acquired Pneumonia", 6],
  ["SPEHR Ischemic Stroke", 6],
];

export const fixtureQuality: QualityCube = {
  as_of: AS_OF,
  since: { alert: SINCE, cds: SINCE, lab: SINCE },
  rows: EVENTS.flatMap(([t, k, per], e) =>
    NAMES.flatMap((fac, i) =>
      deal(fac, per[i], 2, e).map((r, j) => ({
        h: r.h,
        fac,
        dept: r.dept,
        payer: r.payer,
        t,
        k,
        n: 1,
        ...((t === "alert" && e === 0 && i === 0 && j === 0) || t === "cds" ? { open: 1 } : {}),
      })),
    ),
  ),
  cohorts: COHORTS.flatMap(([k, n], c) =>
    Array.from({ length: n }, (_, i) => {
      const p = fixtureNow.census[(i + c * 7) % fixtureNow.census.length];
      return { k, fac: p.fac, dept: p.dept, payer: p.payer, n: 1 };
    }),
  ),
};

/** Per facility: medications and imaging over 24 hours, labs since 20:10. */
const ORDERS = {
  med: [122, 149, 91, 95, 108],
  lab: [61, 38, 35, 29, 39],
  rad: [27, 46, 28, 31, 35],
};
const FLAGGED: Record<Flag, number[]> = {
  normal: [37, 17, 13, 22, 20],
  high: [17, 11, 12, 6, 15],
  critical: [2, 6, 1, 0, 1],
  low: [4, 4, 9, 1, 3],
  unflagged: [0, 0, 0, 0, 0],
};
const orderRows = (): OrderRow[] => {
  const out: OrderRow[] = [];
  const add = (k: "med" | "lab" | "rad" | Flag, per: number[], maxHour: number) =>
    NAMES.forEach((fac, i) =>
      deal(fac, per[i], maxHour).forEach((r) =>
        out.push({ h: r.h, fac, dept: r.dept, payer: r.payer, [k]: 1 }),
      ),
    );
  add("med", ORDERS.med, 23);
  add("rad", ORDERS.rad, 23);
  add("lab", ORDERS.lab, 2);
  for (const k of FLAGS) add(k, FLAGGED[k], 2);
  return out;
};
const ITEMS: Record<"med" | "lab" | "rad", [string, number][]> = {
  rad: [
    ["XR", 98],
    ["CT", 47],
    ["US", 20],
    ["MRI", 2],
  ],
  lab: [
    ["Creatinine", 34],
    ["Glucose", 31],
    ["Sodium", 20],
    ["Potassium", 20],
    ["WBC", 18],
    ["Hemoglobin", 17],
    ["Platelets", 14],
    ["Troponin I", 9],
  ],
  med: [
    ["Lisinopril", 167],
    ["Atorvastatin", 65],
    ["Insulin Regular", 58],
    ["Tiotropium", 34],
    ["Aspirin", 31],
    ["Ondansetron", 25],
    ["Acetaminophen", 22],
    ["Heparin", 13],
  ],
};
/** Splits a whole number over the facilities in proportion to `weights`, losing nothing to rounding. */
function split(n: number, weights: number[]): number[] {
  const all = weights.reduce((a, b) => a + b, 0);
  let seen = 0;
  let given = 0;
  return weights.map((w) => {
    seen += w;
    const upTo = Math.round((n * seen) / all);
    const mine = upTo - given;
    given = upTo;
    return mine;
  });
}
export const fixtureOrders: OrdersCube = {
  as_of: AS_OF,
  since: { lab: SINCE },
  median_secs: { med: 120, lab: 8.3, rad: 178.7 },
  rows: orderRows(),
  items: (["med", "lab", "rad"] as const).flatMap((t) =>
    ITEMS[t].flatMap(([k, n]) =>
      split(n, ORDERS[t]).map((n24, i) => ({
        t,
        k,
        fac: NAMES[i],
        n6: t === "lab" ? n24 : Math.round(n24 / 4),
        n12: t === "lab" ? n24 : Math.round(n24 / 2),
        n24,
      })),
    ),
  ),
};

/** Charges of the mockup before tax; shared out by what each facility billed, so they add up to the flow cube. */
const CHARGES: [string, number][] = [
  ["room", 119_213],
  ["admin", 77_055],
  ["consultation", 49_088],
  ["nursing", 30_855],
  ["advanced_imaging", 13_280],
  ["medication", 12_246],
  ["imaging", 12_220],
  ["lab", 1_469],
  ["tax", 15_771],
];
const CHARGED = CHARGES.reduce((n, c) => n + c[1], 0);
const PAID: [number, number][] = [
  [54, 57_393],
  [62, 68_795],
  [51, 54_802],
  [62, 66_798],
  [68, 70_571],
];
const billed = (fac: string, win: number) =>
  fixtureFlow.rows
    .filter((r) => r.fac === fac && r.h < win)
    .reduce((n, r) => n + (r.billed ?? 0), 0);
export const fixtureRevenue: RevenueCube = {
  as_of: AS_OF,
  charges: NAMES.flatMap((fac) =>
    CHARGES.map(([k, v]) => ({
      fac,
      k,
      a6: (billed(fac, 6) * v) / CHARGED,
      a12: (billed(fac, 12) * v) / CHARGED,
      a24: (billed(fac, 24) * v) / CHARGED,
    })),
  ),
  paid: PAID.map(([n, a], i) => ({
    fac: NAMES[i],
    n6: Math.round(n / 4),
    n12: Math.round(n / 2),
    n24: n,
    auto6: Math.round(n / 4),
    auto12: Math.round(n / 2),
    auto24: n,
    a6: a / 4,
    a12: a / 2,
    a24: a,
  })),
  median_hours_to_pay: 3.1,
};

/**
 * name ("-" = retired), code system, extensional or intensional, day published in December, codes, consumers bound,
 * uses, kinds, reads, last read, readers, alerts in 24 hours
 */
type SetToken = [
  string,
  string,
  string,
  number,
  number,
  number,
  number,
  string,
  number,
  string | null,
  string[],
  number,
];
const SETS: SetToken[] = [
  [
    "SPEHR CT Abdomen and Pelvis",
    "CPT",
    "e",
    11,
    3,
    1,
    0,
    "",
    1013,
    "22T09:30",
    ["Auto Admin — Invoice Imaging Charges"],
    0,
  ],
  [
    "Anticoagulants",
    "RxNorm",
    "e",
    7,
    30,
    1,
    3,
    "discharge_instruction drug_condition_alert drug_pair_alert",
    155,
    "22T09:20",
    ["Safety Alerts Engine"],
    24,
  ],
  [
    "High Acuity ED Presentations",
    "SNOMED CT",
    "e",
    7,
    17,
    1,
    2,
    "cohort_tile condition_alert",
    155,
    "22T09:20",
    ["Safety Alerts Engine"],
    33,
  ],
  ["NSAIDs", "RxNorm", "e", 7, 36, 2, 0, "", 155, "22T09:20", ["Safety Alerts Engine"], 13],
  [
    "Sepsis Indicators",
    "SNOMED CT",
    "e",
    7,
    6,
    1,
    3,
    "board_alert condition_alert order_set_trigger",
    155,
    "22T09:20",
    ["Safety Alerts Engine"],
    5,
  ],
  [
    "Slurred speech",
    "SNOMED CT",
    "i",
    7,
    2,
    1,
    1,
    "condition_alert",
    149,
    "22T09:20",
    ["Safety Alerts Engine"],
    4,
  ],
  [
    "Weakness of face muscles",
    "SNOMED CT",
    "i",
    7,
    25,
    1,
    1,
    "condition_alert",
    149,
    "22T09:20",
    ["Safety Alerts Engine"],
    4,
  ],
  [
    "SPEHR Ischemic Stroke",
    "SNOMED CT",
    "e",
    11,
    6,
    3,
    9,
    "board_alert care_gap chart_chip coding_lookup cohort_tile condition_alert follow_up_rule nursing_task order_set_suggestion",
    117,
    "22T09:20",
    ["Safety Alerts Engine", "Patient Condition Flags"],
    22,
  ],
  [
    "Chest pain",
    "SNOMED CT",
    "i",
    7,
    134,
    1,
    1,
    "order_set_trigger",
    115,
    "22T09:23",
    ["CDS Order Sets"],
    0,
  ],
  [
    "Confusional state",
    "SNOMED CT",
    "i",
    7,
    62,
    1,
    1,
    "condition_alert",
    115,
    "22T09:20",
    ["Safety Alerts Engine"],
    5,
  ],
  [
    "Fever",
    "SNOMED CT",
    "i",
    7,
    115,
    1,
    1,
    "order_set_trigger",
    115,
    "22T09:23",
    ["CDS Order Sets"],
    0,
  ],
  [
    "SPEHR Community Acquired Pneumonia",
    "SNOMED CT",
    "e",
    11,
    7,
    2,
    2,
    "coding_lookup order_set_trigger",
    76,
    "22T09:23",
    ["CDS Order Sets"],
    0,
  ],
  [
    "Atrial Fibrillation",
    "SNOMED CT",
    "i",
    7,
    19,
    1,
    1,
    "chart_chip",
    2,
    "18T11:33",
    ["Patient Condition Flags"],
    0,
  ],
  [
    "COPD",
    "SNOMED CT",
    "i",
    7,
    46,
    1,
    4,
    "care_gap chart_chip cohort_tile discharge_instruction",
    2,
    "18T11:33",
    ["Patient Condition Flags"],
    0,
  ],
  [
    "Coronary arteriosclerosis",
    "SNOMED CT",
    "i",
    7,
    63,
    1,
    1,
    "chart_chip",
    2,
    "18T11:33",
    ["Patient Condition Flags"],
    0,
  ],
  [
    "Gastroesophageal reflux disease and descendants",
    "SNOMED CT",
    "i",
    8,
    13,
    1,
    1,
    "chart_chip",
    2,
    "18T11:33",
    ["Patient Condition Flags"],
    0,
  ],
  [
    "Hypertension",
    "SNOMED CT",
    "i",
    7,
    133,
    2,
    2,
    "chart_chip coding_lookup",
    2,
    "18T11:33",
    ["Patient Condition Flags"],
    0,
  ],
  [
    "SPEHR Hyperlipidemia",
    "SNOMED CT",
    "e",
    11,
    6,
    2,
    2,
    "chart_chip coding_lookup",
    2,
    "18T11:33",
    ["Patient Condition Flags"],
    0,
  ],
  [
    "-SPEHR Inpatient Only Procedures (Starter Set)",
    "CPT",
    "e",
    11,
    8,
    0,
    0,
    "",
    2,
    "18T11:33",
    ["Auto Admin — Isolation/Status Flags"],
    0,
  ],
  [
    "Type 2 diabetes mellitus",
    "SNOMED CT",
    "i",
    7,
    14,
    1,
    4,
    "care_gap chart_chip cohort_tile follow_up_rule",
    2,
    "18T11:33",
    ["Patient Condition Flags"],
    0,
  ],
  [
    "Fall",
    "SNOMED CT",
    "i",
    7,
    230,
    1,
    2,
    "chart_chip nursing_task",
    1,
    "18T11:33",
    ["Patient Condition Flags"],
    0,
  ],
  ["-Abdominal pain", "SNOMED CT", "i", 7, 121, 0, 0, "", 0, null, [], 0],
  ["-Backache", "SNOMED CT", "i", 7, 60, 0, 0, "", 0, null, [], 0],
  ["-Dyspnea", "SNOMED CT", "i", 7, 47, 0, 0, "", 0, null, [], 0],
  ["Penicillin Class Drugs", "RxNorm", "e", 7, 39, 1, 0, "", 0, null, [], 17],
  [
    "SPEHR Atrial Fibrillation",
    "SNOMED CT",
    "e",
    11,
    5,
    1,
    3,
    "care_gap coding_lookup cohort_tile",
    0,
    null,
    [],
    0,
  ],
  [
    "SPEHR Chronic Condition Risk Adjustment Diagnoses",
    "ICD-10-CM",
    "e",
    11,
    8,
    1,
    0,
    "",
    0,
    null,
    [],
    0,
  ],
  ["SPEHR Penicillin and Beta Lactam Allergens", "SNOMED CT", "e", 11, 8, 1, 0, "", 0, null, [], 0],
];
const pairs = (s: string) =>
  s.split(" ").map((x) => {
    const [k, n] = x.split(":");
    return { k, n: Number(n) };
  });
const statuses = (s: string) => pairs(s).map(({ k, n }) => ({ status: k, n }));
const rules = (t: "alert" | "order_set" | "care_gap", s: string) =>
  pairs(s).map(({ k, n }) => ({ t, k, n: Math.max(0, n), ready: n >= 0 })); // -1 = waiting for a set
const waitingFor = (name: string, kinds: string, uses = 1, stage: string | null = null) => ({
  name,
  uses,
  kinds: kinds.split(" "),
  stage,
});

export const fixtureTerminology: TerminologyData = {
  as_of: "2026-12-22T09:36:00.000Z",
  since: { alert: SINCE, cds: SINCE },
  tracking_since: "2026-12-11T17:45:04.083Z",
  requests_since: "2026-11-12T12:16:27.496Z",
  sets: SETS.map(
    ([name, vocab, type, pub, codes, bound, uses, kinds, reads, last, readers, alerts]) => ({
      name: name.replace(/^-/, ""),
      status: name.startsWith("-") ? "deprecated" : "published",
      vocab,
      type: type === "i" ? "intensional" : "extensional",
      published: `2026-12-${String(pub).padStart(2, "0")}`,
      codes,
      bound,
      uses,
      kinds: kinds ? kinds.split(" ") : [],
      reads,
      last_read: last && `2026-12-${last}:36.000Z`,
      readers,
      alerts,
    }),
  ),
  uses: [
    ["chart_chip", 9, 0],
    ["cohort_tile", 7, 2],
    ["condition_alert", 6, 0],
    ["care_gap", 5, 4],
    ["order_set_trigger", 5, 1],
    ["coding_lookup", 5, 0],
    ["board_alert", 3, 1],
    ["discharge_instruction", 3, 1],
    ["follow_up_rule", 3, 1],
    ["nursing_task", 3, 1],
    ["order_set_suggestion", 3, 2],
    ["drug_pair_alert", 1, 0],
    ["drug_condition_alert", 1, 0],
  ].map(([kind, n, waiting]) => ({ kind: String(kind), n: Number(n), waiting: Number(waiting) })),
  waiting: [
    waitingFor(
      "SPEHR Heart Failure",
      "care_gap cohort_tile discharge_instruction",
      3,
      "authoring_in_vsac",
    ),
    waitingFor("SPEHR Statins", "care_gap", 2),
    waitingFor("Acute Coronary Syndrome Presentations", "order_set_trigger"),
    waitingFor("SPEHR ACE Inhibitors and ARBs", "care_gap"),
    waitingFor("SPEHR Acute Coronary Syndrome", "board_alert"),
    waitingFor("SPEHR Acute Pulmonary Embolism", "order_set_suggestion"),
    waitingFor("SPEHR Fall Risk Conditions", "nursing_task", 1, "authoring_in_vsac"),
    waitingFor("SPEHR Hyperglycemic Crisis", "order_set_suggestion"),
    waitingFor("SPEHR Inhaled Anticholinergic Bronchodilators", "care_gap"),
    waitingFor("SPEHR Malignant Neoplastic Disease", "cohort_tile"),
    waitingFor("SPEHR Readmission Risk Conditions (HRRP)", "follow_up_rule"),
  ],
  rules: [
    ...rules(
      "alert",
      "rule1-drug-allergy:17 rule14-duplicate-anticoagulant:1 rule16-anticoagulant-acute-stroke:10 rule2-anticoag-bleed:13 rule3-high-acuity:33 rule4-sepsis:5 rule5-stroke-signs:20 rule6-acute-confusion:5",
    ),
    ...rules(
      "order_set",
      "acs:33 infection-workup:19 acute-ischemic-stroke:12 sepsis-bundle:5 dka-hhs:-1 pulmonary-embolism:-1",
    ),
    ...rules(
      "care_gap",
      "anticoagulation-af:8 acei-arb-hf:-1 maintenance-inhaler-copd:-1 statin-diabetes:-1 statin-ischemic-stroke:-1",
    ),
  ],
  packets: statuses(
    "draft:15 needs_clinical_decision:3 ready_to_author:1 authoring_in_vsac:10 imported:19 bound:9 withdrawn:31",
  ),
  requests: statuses(
    "awaiting_steward:206 superseded:128 authored_in_vsac:23 clarification_needed:8 resolved:6 kept:6 sent_to_vsac:1",
  ),
  findings: [
    { kind: "subset_duplicate", status: "dismissed", n: 1 },
    { kind: "code_wiring", status: "done", n: 16 },
    { kind: "inert_binding", status: "resolved", n: 7 },
    { kind: "unbound_matches_data", status: "resolved", n: 10 },
  ],
};
