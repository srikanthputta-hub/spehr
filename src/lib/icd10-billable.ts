/**
 * Keeps category headers and unfinished codes out of diagnosis lists. UMLS crosswalks return every descendant level
 * of a concept, including headers such as M54.5 that cannot be reported on a claim.
 *
 * `public.icd10_billable()` (20261222190000_principal_diagnosis.sql) is the SQL copy; principal-diagnosis.db.test.ts
 * checks that both give the same answer.
 */

/** Header or outdated code → the "unspecified" billable code with the same meaning. */
export const BILLABLE_FOR_HEADER: Record<string, string> = {
  C80: "C80.1",
  E10: "E10.9",
  "E10.1": "E10.10",
  E11: "E11.9",
  "E11.0": "E11.00",
  "E11.1": "E11.10",
  "E13.1": "E13.10",
  "I26.0": "I26.09",
  "I26.9": "I26.99",
  "I71.4": "I71.40",
  I95: "I95.9",
  "J96.0": "J96.00",
  "J96.2": "J96.20",
  K35: "K35.80",
  "K35.2": "K35.209",
  "K35.20": "K35.209",
  "K35.21": "K35.219",
  "K35.3": "K35.30",
  "K35.8": "K35.80",
  "K35.89": "K35.890",
  K40: "K40.90",
  "K40.0": "K40.00",
  "K40.1": "K40.10",
  "K40.9": "K40.90",
  K46: "K46.9",
  "K80.0": "K80.00",
  "K56.6": "K56.609",
  L50: "L50.9",
  "M25.5": "M25.50",
  "M25.53": "M25.539",
  "M25.56": "M25.569",
  "M54.5": "M54.50",
  "M84.35": "M84.359A",
  "M84.359": "M84.359A",
  R05: "R05.9",
  "R06.0": "R06.00",
  R30: "R30.9",
  R35: "R35.89",
  R51: "R51.9",
  "R65.2": "R65.20",
  S06: "S06.9X0A",
  "S06.9": "S06.9X0A",
  "S52.5": "S52.509A",
  "S63.50": "S63.509A",
  "S63.501": "S63.501A",
  "S63.502": "S63.502A",
  "S63.59": "S63.599A",
  "S72.00": "S72.009A",
  "S93.4": "S93.409A",
  "S93.40": "S93.409A",
  "S93.402": "S93.402A",
  "S93.411": "S93.411A",
  "S93.412": "S93.412A",
  "S93.421": "S93.421A",
  "S93.422": "S93.422A",
  "S93.431": "S93.431A",
  "S93.432": "S93.432A",
  "S93.49": "S93.499A",
  T07: "T07.XXXA",
  "T67.1": "T67.1XXA",
  "T78.2": "T78.2XXA",
  "T78.40": "T78.40XA",
  W19: "W19.XXXA",
};

/**
 * Codes that need a 7th character: injuries and poisonings S00–T79 (not the burn-extent codes T30–T32),
 * complications T80–T85 and T88 (not T86 and T87), external causes W00–Y38, and pathological or stress fractures M80 and M84.3–M84.6.
 */
const NEEDS_SEVENTH = /^(?:S\d\d|T[0-24-7]\d|T3[3-9]|T8[0-58]|[WX]\d\d|Y[0-3]\d|M80|M84\.[3-6])/;

/** The billable code for `code`: itself when complete, its replacement when known, otherwise null. */
export function toBillableIcd10(code: string | null | undefined): string | null {
  const c = (code ?? "").trim().toUpperCase();
  if (!c) return null;
  const mapped = BILLABLE_FOR_HEADER[c];
  if (mapped) return mapped;
  if (NEEDS_SEVENTH.test(c) && c.replace(".", "").length < 7) return null;
  return c;
}

/** A diagnosis list with headers replaced, codes without a billable form dropped, and duplicates removed. */
export function billableIcd10List(codes: Array<string | null | undefined>): string[] {
  return Array.from(new Set(codes.map(toBillableIcd10).filter((c): c is string => c !== null)));
}
