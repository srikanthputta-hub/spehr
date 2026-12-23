/**
 * Every allergy on a patient's chart, by type. "NKDA" is only true of drugs, so it is shown only when there is no
 * allergy of any kind; a patient with a latex or shellfish allergy is never shown as NKDA.
 */
export type AllergyType = "Drug" | "Latex" | "Food" | "Contrast" | "Environmental";
export interface AllergyItem {
  name: string;
  reaction: string | null;
  type: AllergyType;
}

const NONE =
  /^(?:nkda|nka|none|none (?:known|reported)|no known (?:drug |food |environmental )?allerg(?:y|ies).*|n\/a|-|—)$/i;
const FOOD = /peanut|nut\b|nuts\b|shellfish|shrimp|egg|dairy|milk|soy|wheat|gluten|fish|sesame/i;

const typeOf = (name: string, source: "drug" | "other"): AllergyType => {
  if (/latex/i.test(name)) return "Latex";
  if (/contrast|iodine|iodinated/i.test(name)) return "Contrast";
  if (FOOD.test(name)) return "Food";
  return source === "drug" ? "Drug" : "Environmental";
};

/** Splits on commas and semicolons that are not inside brackets. */
const split = (raw: string | null | undefined) =>
  (raw ?? "")
    .split(/[;,\n](?![^(]*\))/)
    .map((s) => s.trim())
    .filter((s) => s && !NONE.test(s));

export interface AllergySource {
  allergies?: string | null;
  environmental_allergies?: string | null;
}

export function allergyList(p: AllergySource): AllergyItem[] {
  const seen = new Set<string>();
  const out: AllergyItem[] = [];
  const add = (raw: string, source: "drug" | "other") => {
    const m = raw.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
    const name = (m ? m[1] : raw).trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return;
    seen.add(key);
    out.push({ name, reaction: m ? m[2].trim() : null, type: typeOf(name, source) });
  };
  for (const a of split(p.allergies)) add(a, "drug");
  for (const a of split(p.environmental_allergies)) add(a, "other");
  return out;
}

/** One line for a header: "Penicillin (Hives), Latex, Shellfish", or "NKDA" when nothing is recorded. */
export function allergySummary(p: AllergySource): string {
  const list = allergyList(p);
  return list.length === 0
    ? "NKDA"
    : list.map((a) => (a.reaction ? `${a.name} (${a.reaction})` : a.name)).join(", ");
}

/**
 * The allergy rows of a chart plus every allergy written only on the patient record. Many patients have the second and
 * no rows, and a document built from the rows alone would call them NKDA.
 */
export function withRecordedAllergies<T extends { substance: string | null }>(
  rows: T[],
  patient: AllergySource,
): (T | { substance: string; reaction: string | null; severity: null; status: string })[] {
  const listed = new Set(rows.map((r) => r.substance?.trim().toLowerCase()));
  return [
    ...rows,
    ...allergyList(patient)
      .filter((a) => !listed.has(a.name.toLowerCase()))
      .map((a) => ({
        substance: a.name,
        reaction: a.reaction,
        severity: null,
        status: "active",
      })),
  ];
}
