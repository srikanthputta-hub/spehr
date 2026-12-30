import type { CodedItem } from "@/lib/coding-pipeline";
import { VITALS_LOINC } from "@/lib/vitals-loinc-map";

/**
 * A row of `nlp_audit_logs`: the text of one admission and the codes that were read from it. The two JSON columns hold
 * what `runSixStreamPipeline` writes.
 */
export interface CodingAudit {
  id: string;
  patient_mrn: string;
  raw_text: string | null;
  extraction_mapping: {
    streams?: Record<string, { status?: string } | undefined>;
    validation?: Record<string, string | undefined>;
  } | null;
  standardized_output: Record<string, CodedItem[] | Record<string, string> | undefined> | null;
  /** Between 0 and 1. */
  confidence_score: number | null;
  status: string | null;
  created_at: string;
  updated_at: string | null;
  approved_by: string | null;
}

/** One code read from the text. */
export interface ReadCode {
  system: string;
  code: string;
  display: string;
  /** Why the code is in none of the value sets; null when it is in one, or was not checked. */
  problem: string | null;
}

const text = (v: unknown) => (v == null ? "" : String(v));

/** The parts of an admission that are coded, by the letter the pipeline gives them. */
const PARTS: [
  key: string,
  title: string,
  codesOf: (i: CodedItem) => [string, unknown, unknown][],
][] = [
  ["a", "Chief complaint and history", problemCodes],
  ["b", "Past medical history", problemCodes],
  ["c", "Medications", (i) => [["RxNorm", i.rxnorm_code, i.rxnorm_display ?? i.name]]],
  [
    "d",
    "Allergies",
    (i) => [
      ["SNOMED CT", i.substance_snomed, i.substance],
      ["RxNorm", i.substance_rxcui, i.substance],
      ["SNOMED CT", i.reaction_snomed, "Reaction"],
    ],
  ],
  ["f", "Laboratory results", (i) => [["LOINC", i.loinc_code, i.loinc_display ?? i.test_name]]],
];

function problemCodes(i: CodedItem): [string, unknown, unknown][] {
  return [
    ["SNOMED CT", i.snomed_code, i.snomed_display],
    ["ICD-10-CM", i.icd10_code, i.icd10_display],
  ];
}

const STATUS: Record<string, string> = {
  coded: "Coded",
  partial: "Partly coded",
  failed: "Not coded",
};

export interface CodedPart {
  key: string;
  title: string;
  status: string;
  /** True when a code of this part is in none of the value sets. */
  toReview: boolean;
  codes: ReadCode[];
}

/** What was read from each part of the admission. */
export function codedParts(row: CodingAudit): CodedPart[] {
  const part = (key: string, title: string, codes: ReadCode[]): CodedPart => ({
    key,
    title,
    codes,
    status: STATUS[text(row.extraction_mapping?.streams?.[key]?.status)] ?? "Not recorded",
    toReview: row.extraction_mapping?.validation?.[key] === "needs_review",
  });
  const parts = PARTS.map(([key, title, codesOf]) => {
    const items = row.standardized_output?.[`stream_${key}`];
    return part(
      key,
      title,
      (Array.isArray(items) ? items : []).flatMap((item) =>
        codesOf(item)
          .filter(([, code]) => text(code))
          .map(([system, code, display], n) => ({
            system,
            code: text(code),
            display: text(display),
            // The check is made on the first code of an item.
            problem:
              n === 0 && item.validated === false
                ? text(item.validation_reason) || "Not in a value set"
                : null,
          })),
      ),
    );
  });
  const vitals = row.standardized_output?.stream_e;
  const vitalCodes = Object.entries(vitals && !Array.isArray(vitals) ? vitals : {}).map(
    ([field, code]) => ({
      system: "LOINC",
      code,
      display: VITALS_LOINC[field]?.display ?? field.replace(/_/g, " "),
      problem: null,
    }),
  );
  parts.splice(4, 0, part("e", "Vital signs", vitalCodes));
  return parts;
}

/** How long a row waits for a person before the simulation approves it: longer when a code needs a look. */
export const APPROVE_AFTER_MS = 180_000;
export const APPROVE_AFTER_REVIEW_MS = 360_000;

/** When the simulation approves a row nobody has reviewed. Counted from the admission, or from the row itself. */
export function approvalDue(row: CodingAudit, admittedAt: string | undefined): number {
  return (
    Date.parse(admittedAt ?? row.created_at) +
    (row.status === "needs_review" ? APPROVE_AFTER_REVIEW_MS : APPROVE_AFTER_MS)
  );
}
