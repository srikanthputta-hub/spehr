/**
 * Local SNOMED CT <-> ICD-10-CM map for the diagnoses spehr itself uses (history checkboxes, department templates and
 * complaint coding). Used only when the UMLS crosswalk returns nothing: UMLS joins codes through a shared CUI, and many
 * everyday pairs (422504002 Ischemic stroke and I63.9 among them) do not share one.
 *
 * These are category-level maps to the unspecified ICD-10-CM code, not a billing recommendation. When several SNOMED
 * codes share an ICD-10-CM code the first listed is the closest one.
 */

type Row = readonly [snomed: string, snomedName: string, icd10: string, icd10Name: string];

export const LOCAL_CROSSWALK: readonly Row[] = [
  ["422504002", "Ischemic stroke", "I63.9", "Cerebral infarction, unspecified"],
  ["230690007", "Cerebrovascular accident", "I63.9", "Cerebral infarction, unspecified"],
  ["84114007", "Heart failure", "I50.9", "Heart failure, unspecified"],
  ["42343007", "Congestive heart failure", "I50.9", "Heart failure, unspecified"],
  ["709044004", "Chronic kidney disease", "N18.9", "Chronic kidney disease, unspecified"],
  ["14669001", "Acute kidney injury", "N17.9", "Acute kidney failure, unspecified"],
  [
    "44054006",
    "Type 2 diabetes mellitus",
    "E11.9",
    "Type 2 diabetes mellitus without complications",
  ],
  ["73211009", "Diabetes mellitus", "E11.9", "Type 2 diabetes mellitus without complications"],
  [
    "46635009",
    "Type 1 diabetes mellitus",
    "E10.9",
    "Type 1 diabetes mellitus without complications",
  ],
  [
    "420422005",
    "Ketoacidosis due to diabetes mellitus",
    "E11.10",
    "Type 2 diabetes mellitus with ketoacidosis without coma",
  ],
  ["49436004", "Atrial fibrillation", "I48.91", "Unspecified atrial fibrillation"],
  [
    "13645005",
    "Chronic obstructive pulmonary disease",
    "J44.9",
    "Chronic obstructive pulmonary disease, unspecified",
  ],
  [
    "195951007",
    "Acute exacerbation of chronic obstructive airways disease",
    "J44.1",
    "Chronic obstructive pulmonary disease with (acute) exacerbation",
  ],
  ["195967001", "Asthma", "J45.909", "Unspecified asthma, uncomplicated"],
  ["233604007", "Pneumonia", "J18.9", "Pneumonia, unspecified organism"],
  ["385093006", "Community acquired pneumonia", "J18.9", "Pneumonia, unspecified organism"],
  [
    "54150009",
    "Upper respiratory infection",
    "J06.9",
    "Acute upper respiratory infection, unspecified",
  ],
  ["91302008", "Sepsis", "A41.9", "Sepsis, unspecified organism"],
  ["76571007", "Septic shock", "R65.21", "Severe sepsis with septic shock"],
  ["85189001", "Acute appendicitis", "K35.80", "Unspecified acute appendicitis"],
  ["74400008", "Appendicitis", "K37", "Unspecified appendicitis"],
  ["22298006", "Myocardial infarction", "I21.9", "Acute myocardial infarction, unspecified"],
  ["394659003", "Acute coronary syndrome", "I24.9", "Acute ischemic heart disease, unspecified"],
  [
    "53741008",
    "Coronary arteriosclerosis",
    "I25.10",
    "Atherosclerotic heart disease of native coronary artery without angina pectoris",
  ],
  [
    "59282003",
    "Pulmonary embolism",
    "I26.99",
    "Other pulmonary embolism without acute cor pulmonale",
  ],
  ["38341003", "Hypertension", "I10", "Essential (primary) hypertension"],
  ["55822004", "Hyperlipidemia", "E78.5", "Hyperlipidemia, unspecified"],
  ["84757009", "Epilepsy", "G40.909", "Epilepsy, unspecified, not intractable"],
  ["40930008", "Hypothyroidism", "E03.9", "Hypothyroidism, unspecified"],
  [
    "35489007",
    "Depressive disorder",
    "F32.9",
    "Major depressive disorder, single episode, unspecified",
  ],
  ["48694002", "Anxiety", "F41.9", "Anxiety disorder, unspecified"],
  [
    "235595009",
    "Gastroesophageal reflux disease",
    "K21.9",
    "Gastro-esophageal reflux disease without esophagitis",
  ],
  ["68566005", "Urinary tract infection", "N39.0", "Urinary tract infection, site not specified"],
  [
    "64859006",
    "Osteoporosis",
    "M81.0",
    "Age-related osteoporosis without current pathological fracture",
  ],
  ["239873007", "Osteoarthritis of knee", "M17.9", "Osteoarthritis of knee, unspecified"],
  [
    "254837009",
    "Malignant neoplasm of breast",
    "C50.919",
    "Malignant neoplasm of unspecified site of unspecified female breast",
  ],
  [
    "363358000",
    "Malignant neoplasm of lung",
    "C34.90",
    "Malignant neoplasm of unspecified part of unspecified bronchus or lung",
  ],
  ["363406005", "Malignant neoplasm of colon", "C18.9", "Malignant neoplasm of colon, unspecified"],
  ["399068003", "Malignant neoplasm of prostate", "C61", "Malignant neoplasm of prostate"],
  ["34095006", "Dehydration", "E86.0", "Dehydration"],
  ["386661006", "Fever", "R50.9", "Fever, unspecified"],
  ["29857009", "Chest pain", "R07.9", "Chest pain, unspecified"],
  ["267036007", "Dyspnea", "R06.00", "Dyspnea, unspecified"],
  ["21522001", "Abdominal pain", "R10.9", "Unspecified abdominal pain"],
  ["25064002", "Headache", "R51.9", "Headache, unspecified"],
  ["422587007", "Nausea", "R11.0", "Nausea"],
  ["422400008", "Vomiting", "R11.10", "Vomiting, unspecified"],
  ["62315008", "Diarrhea", "R19.7", "Diarrhea, unspecified"],
  ["80313002", "Palpitations", "R00.2", "Palpitations"],
  ["84229001", "Fatigue", "R53.83", "Other fatigue"],
];

export type CrosswalkMatch = {
  code: string;
  name: string;
  source: "UMLS" | "local map";
  mapType?: string;
  cui?: string;
};

export type Crosswalk = { matches: CrosswalkMatch[]; sourceName: string | null };

const norm = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The local map's answer for a code, or none for a vocabulary pair or code it does not hold. Pure. */
export function localCrosswalk(from: string, code: string, to: string): Crosswalk {
  const forward = from === "SNOMED CT" && to === "ICD-10-CM";
  const back = from === "ICD-10-CM" && to === "SNOMED CT";
  const rows =
    forward || back
      ? LOCAL_CROSSWALK.filter((r) => norm(r[forward ? 0 : 2]) === norm(code) && norm(code))
      : [];
  return {
    matches: rows.map((r) => ({
      code: r[forward ? 2 : 0],
      name: r[forward ? 3 : 1],
      source: "local map",
      mapType: "Related (local map)",
    })),
    sourceName: rows[0]?.[forward ? 1 : 3] ?? null,
  };
}

type UmlsRow = Record<string, string | undefined>;
/** What umls-proxy's `crosswalk` action returns. */
type UmlsReply = {
  data: { matches?: UmlsRow[]; result?: UmlsRow | null } | null;
  error: { message: string } | null;
};

/**
 * Asks UMLS first and uses the local map when UMLS has no match or cannot be reached. Throws only when UMLS failed and
 * the local map has no answer either, so a failure is never shown as "no crosswalk".
 */
export async function crosswalkWithFallback(
  askUmls: () => Promise<UmlsReply>,
  from: string,
  code: string,
  to: string,
): Promise<Crosswalk> {
  let failure: Error | null = null;
  try {
    const { data, error } = await askUmls();
    if (error) throw new Error(error.message);
    const rows = Array.isArray(data?.matches) ? data.matches : data?.result ? [data.result] : [];
    const matches = rows
      .filter((m) => m?.code)
      .map((m) => ({
        code: String(m.code),
        name: m.name ?? "",
        source: "UMLS" as const,
        mapType: m.mapType || m.relation || m.rela || undefined,
        cui: m.cui || m.ui || undefined,
      }));
    if (matches.length > 0) return { matches, sourceName: null };
  } catch (e) {
    failure = e instanceof Error ? e : new Error(String(e));
  }
  const local = localCrosswalk(from, code, to);
  if (local.matches.length === 0 && failure) throw failure;
  return local;
}
