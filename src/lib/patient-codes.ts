/**
 * A patient's diagnosis codes as the operations readers see them: the union of `conditions.snomed_code` and the
 * admission codes on `patients.snomed_codes` (docs/use-catalogue/wave3.md, structural gap 2).
 *
 * Most scenario codes (AMI/ACS, pneumonia, ...) sit only on patients.snomed_codes, so a reader of `conditions` alone
 * never saw them. The consult-trigger and isolation banners (ClinicalTriggersBanner.tsx), the bed board's isolation
 * badge (BedManagementBoard.tsx) and the cohort tiles (useCohortCounts.ts) match against this union, as the care gaps
 * and the safety engine already do. A patient who matched before still matches: the union only adds codes.
 *
 * Pure helpers plus two loaders that read through a structural client and never throw.
 */
import { CONSULT_SET, ISOLATION_SET, withAttributes } from "@/lib/value-set-attributes";

/** The trimmed, non-empty codes on a patients row's snomed_codes (anything else: none). Pure. */
export function patientSnomedCodes(row: unknown): string[] {
  const arr =
    row && typeof row === "object" ? (row as { snomed_codes?: unknown }).snomed_codes : null;
  return (Array.isArray(arr) ? arr : []).map((c) => String(c ?? "").trim()).filter(Boolean);
}

type AnyRow = Record<string, unknown>;
const str = (v: unknown) => String(v ?? "").trim();

/** conditions.snomed_code of every row plus the patient row's snomed_codes, as one set. Pure. */
export function unionDiagnosisCodes(conditionRows: unknown, patientRow?: unknown): Set<string> {
  const out = new Set<string>();
  for (const r of Array.isArray(conditionRows) ? (conditionRows as AnyRow[]) : []) {
    const c = str(r?.snomed_code);
    if (c) out.add(c);
  }
  for (const c of patientSnomedCodes(patientRow)) out.add(c);
  return out;
}

/** The latest patients row per MRN (by admission_time; a row without one loses to one with it). Pure. */
export function latestPatientRowByMrn<T extends AnyRow>(rows: unknown): Map<string, T> {
  const out = new Map<string, T>();
  const at = (r: AnyRow) => {
    const t = Date.parse(str(r.admission_time));
    return Number.isNaN(t) ? -Infinity : t;
  };
  for (const r of Array.isArray(rows) ? (rows as T[]) : []) {
    const mrn = str(r?.mrn);
    if (!mrn) continue;
    const prev = out.get(mrn);
    if (!prev || at(r) >= at(prev)) out.set(mrn, r);
  }
  return out;
}

/** Per MRN: the union of its condition codes and its latest patients row's snomed_codes. Pure. */
export function diagnosisCodesByMrn(
  conditionRows: unknown,
  patientRows: unknown,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const into = (mrn: string) => {
    let s = out.get(mrn);
    if (!s) out.set(mrn, (s = new Set()));
    return s;
  };
  for (const r of Array.isArray(conditionRows) ? (conditionRows as AnyRow[]) : []) {
    const mrn = str(r?.mrn);
    const c = str(r?.snomed_code);
    if (mrn && c) into(mrn).add(c);
  }
  for (const [mrn, row] of latestPatientRowByMrn(patientRows))
    for (const c of patientSnomedCodes(row)) into(mrn).add(c);
  return out;
}

/** The part of a Supabase client the loaders need. */
export type CodesClient = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (table: string) => any;
};

/**
 * One patient's diagnosis codes (every conditions row, any status, as the banner always read them, plus the latest
 * patients row's snomed_codes). A failed read contributes nothing; never throws.
 */
export async function loadDiagnosisCodesForMrn(
  client: CodesClient,
  mrn: string,
): Promise<Set<string>> {
  if (!mrn) return new Set();
  const [conds, pats] = await Promise.all([
    Promise.resolve()
      .then(() => client.from("conditions").select("snomed_code").eq("mrn", mrn))
      .catch(() => null),
    Promise.resolve()
      .then(() =>
        client.from("patients").select("mrn, snomed_codes, admission_time").eq("mrn", mrn),
      )
      .catch(() => null),
  ]);
  const latest = latestPatientRowByMrn((pats as { data?: unknown } | null)?.data).get(mrn);
  return unionDiagnosisCodes((conds as { data?: unknown } | null)?.data, latest);
}

/* ------------------------------------------------------------------ */
/*  Consult and isolation matches                                      */
/* ------------------------------------------------------------------ */

export type TriggerCode = {
  code: string;
  display?: string;
  vocabulary?: string;
  recommended_specialty?: string;
  precaution_type?: string;
};

/** The consult-trigger codes the patient holds, with their specialty filled in. Pure. */
export function consultHitsFor(setCodes: TriggerCode[] | null | undefined, codes: Set<string>) {
  return (setCodes ?? [])
    .filter((c) => codes.has(c.code))
    .map((c) => withAttributes(CONSULT_SET, c));
}

/** The isolation codes the patient holds, with their precaution type filled in. Pure. */
export function isolationHitsFor(setCodes: TriggerCode[] | null | undefined, codes: Set<string>) {
  return (setCodes ?? [])
    .filter((c) => codes.has(c.code))
    .map((c) => withAttributes(ISOLATION_SET, c));
}

/**
 * The bed board's precaution badge per MRN: the precaution type of the first isolation code the patient holds
 * (conditions first, in row order, then patients.snomed_codes), "Contact" when the code has none. Pure.
 */
export function precautionsByMrn(
  setCodes: TriggerCode[] | null | undefined,
  conditionRows: unknown,
  patientRows: unknown,
): Record<string, string> {
  const codeMap = new Map((setCodes ?? []).map((c) => [String(c.code), c]));
  const out: Record<string, string> = {};
  if (codeMap.size === 0) return out;
  for (const [mrn, codes] of diagnosisCodesByMrn(conditionRows, patientRows)) {
    for (const code of codes) {
      const hit = codeMap.get(code);
      if (hit) {
        out[mrn] = withAttributes(ISOLATION_SET, hit).precaution_type ?? "Contact";
        break;
      }
    }
  }
  return out;
}
