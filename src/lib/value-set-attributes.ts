/**
 * Attributes spehr needs beside a VSAC value set.
 *
 * A VSAC value set is a list of codes. The bed board needs a precaution type per isolation diagnosis and the consult
 * banner needs a specialty per trigger diagnosis, and VSAC cannot hold either. The value set says which codes count;
 * this table (src/data/value-set-attributes.json) says what spehr does with each. An attribute carried by the set itself
 * wins; this table fills in what the set lacks.
 */

import data from "@/data/value-set-attributes.json";

export interface CodeAttributes {
  display?: string;
  precaution_type?: string;
  recommended_specialty?: string;
}

const TABLE = data as unknown as Record<string, Record<string, CodeAttributes>>;

export const ISOLATION_SET = "Isolation Precaution Diagnoses";
export const CONSULT_SET = "Specialist Consult Triggers";

/** The attributes for a code in a named value set, or an empty object. */
export function attributesFor(valueSet: string, code: string): CodeAttributes {
  return TABLE[valueSet]?.[String(code).trim()] ?? {};
}

/** The set's code entry with this table's attributes filled in where the set has none. */
export function withAttributes<T extends { code: string }>(
  valueSet: string,
  entry: T,
): T & CodeAttributes {
  const attrs = attributesFor(valueSet, entry.code);
  const merged: Record<string, unknown> = { ...attrs, ...entry };
  // an entry's own empty attribute does not hide the table's
  for (const [k, v] of Object.entries(attrs)) {
    const own = (entry as Record<string, unknown>)[k];
    if (own === undefined || own === null || own === "") merged[k] = v;
  }
  return merged as T & CodeAttributes;
}
