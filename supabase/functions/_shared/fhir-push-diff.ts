// Which parts of a chart the FHIR server does not have yet.
//
// The outbound poll used to PUT a patient's whole chart again for every small
// change. Each send counts against the Supabase transfer allowance, so the poll
// keeps a fingerprint of every resource it delivered (`fhir_push_hashes`) and
// sends only what differs.

type Entry = { request?: { url?: string }; resource?: unknown };

/** 53-bit string hash (cyrb53). Only compared with itself; not for security. */
function fingerprint(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** `changed`: the entries to send. `hashes`: what to remember once they are delivered. */
export function diffEntries<T extends Entry>(
  entries: T[],
  known: Record<string, string> | null | undefined,
): { changed: T[]; hashes: Record<string, string> } {
  // Two rows can share one stable id; the last one wins, as in pushBundle.
  const byUrl = new Map<string, T>();
  for (const e of entries) {
    const url = String(e.request?.url ?? "");
    byUrl.delete(url);
    byUrl.set(url, e);
  }
  const hashes: Record<string, string> = {};
  const changed: T[] = [];
  for (const [url, e] of byUrl) {
    hashes[url] = fingerprint(JSON.stringify(e.resource));
    if (known?.[url] !== hashes[url]) changed.push(e);
  }
  return { changed, hashes };
}

type LabResult = {
  test_name?: string | null;
  result_value?: string | null;
  unit?: string | null;
  flag?: string | null;
  reference_range?: string | null;
};

/**
 * A lab order with the value, unit, flag and range of its own result row. The order's
 * text is a sentence ("Arterial pO2: 43 mmHg [CRITICAL] …") whose first number can
 * belong to the test's name.
 */
export function withLabResult<T extends { test_type?: string | null }>(
  order: T,
  results: LabResult[],
): T & Partial<LabResult> {
  const name = (order.test_type ?? "").trim().toLowerCase();
  const r = name && results.find((x) => (x.test_name ?? "").trim().toLowerCase() === name);
  if (!r || !r.result_value) return order;
  return {
    ...order,
    result_value: r.result_value,
    unit: r.unit,
    flag: r.flag,
    reference_range: r.reference_range,
  };
}

/** FHIR `interpretation` and `referenceRange`, in the same shape as the discharge bundle. */
export function labFlagAndRange(l: LabResult) {
  const word = (l.flag ?? "").trim().toUpperCase();
  const range = (l.reference_range ?? "").trim();
  const code = word.startsWith("H") ? "H" : word.startsWith("L") ? "L" : "A";
  return {
    ...(word
      ? {
          interpretation: [
            {
              coding: [
                {
                  system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
                  code: word === "NORMAL" ? "N" : code,
                  display: word,
                },
              ],
              text: word,
            },
          ],
        }
      : {}),
    ...(range ? { referenceRange: [{ text: range }] } : {}),
  };
}
