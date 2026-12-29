/**
 * What a chart says about allergies, in three honest states: recorded, none (somebody asked), not recorded (nobody
 * did). From the allergies table merged with the two free-text columns on the patient.
 */
import { allergyList, withRecordedAllergies, type AllergySource } from "@/lib/allergies";
import { bannerAllergies } from "@/lib/patient-banner";

export interface AllergyRow {
  substance: string | null;
  reaction?: string | null;
  status?: string | null;
}

export interface ChartAllergies {
  state: "recorded" | "none" | "not-recorded";
  items: { substance: string; reaction: string | null }[];
}

/** A row that was withdrawn is not an allergy; a row without a status still is. */
const WITHDRAWN = /inactive|resolved|refuted|error/i;

export function chartAllergies(
  rows: readonly AllergyRow[],
  patient: AllergySource | null | undefined,
): ChartAllergies {
  const active = rows.filter((r) => r.substance?.trim() && !WITHDRAWN.test(r.status ?? ""));
  // A row that says "NKDA" records that there is none; it is not a substance.
  const substances = active.filter((r) => allergyList({ allergies: r.substance }).length > 0);
  const items = withRecordedAllergies(
    substances.map((r) => ({ substance: r.substance, reaction: r.reaction ?? null })),
    patient ?? {},
  ).map((a) => ({ substance: a.substance!.trim(), reaction: a.reaction?.trim() || null }));
  if (items.length > 0) return { state: "recorded", items };
  const noneOnFile =
    active.length > 0 ||
    bannerAllergies(patient?.allergies, patient?.environmental_allergies).tone === "clear";
  return { state: noneOnFile ? "none" : "not-recorded", items: [] };
}
