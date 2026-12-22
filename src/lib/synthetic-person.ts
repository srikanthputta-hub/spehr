/**
 * Coherent synthetic identities and histories: first names match the recorded sex, dates of birth agree with the age,
 * and history fits the age, the sex, the conditions on file and the presenting complaint.
 *
 * The database generator (`ghost_identity`, `ghost_dob`, `ghost_history` in 20261222170000_data_realism.sql) follows
 * the same rules for automatic admissions.
 */
import { presentingComplaint } from "./clinical-scenarios";
import { hashString } from "./medical-staff";

// prettier-ignore
export const MALE_NAMES = [
  "James", "Robert", "John", "Michael", "William", "David", "Richard", "Joseph", "Thomas", "Charles",
  "Daniel", "Matthew", "Anthony", "Mark", "Steven", "Paul", "Andrew", "Kenneth", "George", "Edward",
  "Carlos", "Luis", "Ahmed", "Wei", "Raj", "Samuel", "Victor", "Henry", "Omar", "Frank",
] as const;
// prettier-ignore
export const FEMALE_NAMES = [
  "Mary", "Patricia", "Linda", "Barbara", "Elizabeth", "Jennifer", "Susan", "Margaret", "Karen", "Nancy",
  "Sarah", "Lisa", "Sandra", "Ashley", "Emily", "Donna", "Carol", "Ruth", "Maria", "Helen",
  "Ana", "Rosa", "Fatima", "Mei", "Priya", "Grace", "Olivia", "Alice", "Leila", "Julia",
] as const;

const has = (list: readonly string[], name: string) =>
  list.some((n) => n.toLowerCase() === name.trim().toLowerCase());

/** The sex a first name is used for in this generator, or null for a name it does not know. */
export function sexForFirstName(name: string | null | undefined): "Male" | "Female" | null {
  if (!name) return null;
  return has(MALE_NAMES, name) ? "Male" : has(FEMALE_NAMES, name) ? "Female" : null;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Age in whole years on `today`, for a YYYY-MM-DD date of birth. */
export function ageFromDob(dob: string, today = new Date()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const t = iso(today);
  const years =
    Number(t.slice(0, 4)) - Number(dob.slice(0, 4)) - (t.slice(5) < dob.slice(5) ? 1 : 0);
  return years >= 0 && years <= 130 ? years : null;
}

/**
 * A date of birth that gives exactly `age` today. The birthday is 1 to 344 days ago, so the age also stays right for
 * the length of a simulated stay. The same seed gives the same day.
 */
export function dobForAge(age: number, seed: string, today = new Date()): string {
  const d = new Date(
    Date.UTC(today.getUTCFullYear() - age, today.getUTCMonth(), today.getUTCDate()),
  );
  d.setUTCDate(d.getUTCDate() - (1 + (hashString(seed) % 344)));
  return iso(d);
}

export interface HistoryInput {
  age: number;
  chronic: readonly string[];
  complaint?: string | null;
  year?: number;
}

const anyOf = (chronic: readonly string[], re: RegExp) => chronic.some((c) => re.test(c));

/** Conditions that are not plausible below an age; used to drop them from a generated history. */
const MIN_AGE: Array<[RegExp, number]> = [
  [/coronary|\bcad\b|heart failure|\bcopd\b|atrial fib|stroke|osteoarthritis/i, 45],
  [/osteoporosis/i, 50],
  [/ckd|chronic kidney/i, 40],
  [/hypertension|hyperlipidemia|type 2 diabetes/i, 30],
];
export function plausibleConditions(conditions: readonly string[], age: number): string[] {
  return conditions.filter((c) => MIN_AGE.every(([re, min]) => !re.test(c) || age >= min));
}

/** Prior operations that fit the patient, never the one the patient is presenting for. */
export function surgeryOptions({ age, chronic, complaint, year }: HistoryInput): string[] {
  const now = year ?? new Date().getUTCFullYear();
  const cc = presentingComplaint(complaint).toLowerCase();
  if (/after hip replacement/.test(cc)) return [`Total hip replacement ${now - 1}`];
  if (/knee replacement|around a knee/.test(cc) && !/needs replacement/.test(cc))
    return [`Total knee replacement ${now - 1}`];
  if (/after bypass/.test(cc)) return [`Coronary artery bypass graft ${now}`];
  if (/after a stent/.test(cc)) return [`Coronary stent ${now - 1}`];
  const out = ["None reported"];
  if (!/append|abdom/.test(cc)) out.push(`Appendectomy ${now - Math.min(12, age - 12)}`);
  if (age >= 35 && !/gallbladder|abdom/.test(cc)) out.push(`Cholecystectomy ${now - 6}`);
  if (age >= 55 && anyOf(chronic, /coronary|\bcad\b/i))
    out.push(`Coronary artery bypass graft ${now - 5}`);
  if (age >= 60 && !/hip/.test(cc)) out.push(`Total hip replacement ${now - 4}`);
  return out;
}

export function hospitalizationOptions({ age, chronic, year }: HistoryInput): string[] {
  const now = year ?? new Date().getUTCFullYear();
  const out = ["No prior admissions"];
  if (age >= 50 || anyOf(chronic, /copd|asthma/i))
    out.push(`Admitted ${now - 3} for pneumonia, 4 day stay`);
  if (anyOf(chronic, /coronary|\bcad\b|hypertension/i) && age >= 40)
    out.push(`ED visit ${now - 2} for chest pain, myocardial infarction excluded`);
  if (anyOf(chronic, /diabetes/i)) out.push(`Admitted ${now - 4} for hyperglycemia, 2 day stay`);
  return out;
}

export interface FamilyHistory {
  conditions: string[];
  notes: string;
}

/** Whole family histories, so the condition list and the notes always say the same thing. */
export function familyHistoryOptions(age: number): FamilyHistory[] {
  if (age < 40)
    return [
      { conditions: ["Hypertension"], notes: "Father living, hypertension. Mother living, well" },
      { conditions: ["Diabetes"], notes: "Mother living, type 2 diabetes. Father living, well" },
      { conditions: [], notes: "Parents and siblings living and well" },
    ];
  return [
    {
      conditions: ["Heart Attack", "Hypertension"],
      notes: "Father died at 68 of myocardial infarction. Mother had hypertension",
    },
    {
      conditions: ["Cancer", "Diabetes"],
      notes: "Mother had breast cancer. Father had type 2 diabetes",
    },
    { conditions: ["Stroke"], notes: "Sibling had a stroke at 55" },
    { conditions: [], notes: "No known hereditary disease in parents or siblings" },
  ];
}

/**
 * Family history as list items. Older automatic admissions stored a random label before unrelated notes
 * ("Mental Illness. Non-contributory."); the bare label is dropped when real notes follow it.
 */
export function familyHistoryItems(raw: string | null | undefined): string[] {
  const parts = (raw ?? "")
    .split(/\.\s+|\.$|;|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const LABEL =
    /^(?:Hypertension|Diabetes|Heart Attack|Stroke|Cancer|Hereditary Disorder|Mental Illness)$/i;
  if (parts.length > 1 && LABEL.test(parts[0])) parts.shift();
  return parts;
}
