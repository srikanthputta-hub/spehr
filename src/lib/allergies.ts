/**
 * Every allergy on a patient's chart, by type. "NKDA" is only true of drugs, so it is shown only when there is no
 * allergy of any kind; a patient with a latex or shellfish allergy is never shown as NKDA. Nor is one with nothing
 * recorded: see allergyStatus.
 */
export type AllergyType = "Drug" | "Latex" | "Food" | "Contrast" | "Environmental";
export interface AllergyItem {
  name: string;
  reaction: string | null;
  type: AllergyType;
}

const NONE =
  /^(?:nkda|nka|none|none (?:known|reported)|no known (?:drug |food |environmental )?allerg(?:y|ies).*|n\/a|-|—)$/i;
/** Somebody wrote down that they do not know, which is neither an allergy nor "none". */
const UNKNOWN =
  /^(?:unknown|not (?:recorded|known|asked|assessed|documented)|unable to (?:assess|obtain)|to be confirmed|tbc)$/i;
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
    .filter((s) => s && !NONE.test(s) && !UNKNOWN.test(s));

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

/** A row of the allergies table: what was charted during the stay, which may not be on the patient record yet. */
export interface ChartedAllergy {
  substance: string | null;
  reaction?: string | null;
}

export interface AllergyStatus {
  /**
   * "recorded": there are allergies. "none": somebody recorded that there are none. "unknown": nothing is recorded, or
   * it could not be read, and the patient must be asked.
   */
  state: "recorded" | "none" | "unknown";
  /** One line: "Penicillin (Hives), Latex", "NKDA" or "Not recorded". */
  text: string;
  items: AllergyItem[];
}

/**
 * What every screen says about a patient's allergies: the patient record and the charted rows together. `charted` is
 * null when the rows have not been read, and then a record without allergies is not called clear.
 */
export function allergyStatus(p: AllergySource, charted: ChartedAllergy[] | null): AllergyStatus {
  const items = allergyList(p);
  const rows = (charted ?? []).map((r) => ({ name: (r.substance ?? "").trim(), r }));
  for (const { name, r } of rows) {
    if (!name || NONE.test(name) || UNKNOWN.test(name)) continue;
    const known = items.find((i) => i.name.toLowerCase() === name.toLowerCase());
    const reaction = r.reaction?.trim() || null;
    if (known) known.reaction ??= reaction;
    else items.push({ name, reaction, type: typeOf(name, "drug") });
  }
  if (items.length > 0)
    return {
      state: "recorded",
      text: items.map((a) => (a.reaction ? `${a.name} (${a.reaction})` : a.name)).join(", "),
      items,
    };
  if (charted === null) return { state: "unknown", text: "Not confirmed", items };
  const saysNone =
    (p.allergies ?? "").split(/[;,\n]/).some((s) => NONE.test(s.trim())) ||
    rows.some(({ name }) => NONE.test(name));
  return saysNone
    ? { state: "none", text: "NKDA", items }
    : { state: "unknown", text: "Not recorded", items };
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
