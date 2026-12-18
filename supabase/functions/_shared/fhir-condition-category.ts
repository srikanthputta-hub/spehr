/**
 * The FHIR Condition.category for a `conditions` row, from its own `category` column (wave 4 structural gap 11).
 *
 * The outbound poll (fhir-outbound-poll) used to label every Condition an encounter diagnosis, although about half the
 * rows are problem-list items (chronic hypertension, diabetes, COPD). The column holds "encounter-diagnosis",
 * "problem-list-item" or "medical-history" (live, 2026-12-18). "medical-history" is not a code of the base
 * condition-category system; past history is a problem-list item, as the admission bundle already sends it
 * (fhir-admission-discharge.ts buildPmhConditions). Anything else, or no category (the chief-complaint Condition),
 * stays an encounter diagnosis, as before. Pure.
 */

export const CONDITION_CATEGORY_SYSTEM = "http://terminology.hl7.org/CodeSystem/condition-category";

export type FhirConditionCategory = {
  coding: Array<{ system: string; code: string; display: string }>;
};

export function conditionCategoryFor(category: unknown): FhirConditionCategory[] {
  const c = String(category ?? "")
    .trim()
    .toLowerCase();
  const problem = c === "problem-list-item" || c === "medical-history";
  return [
    {
      coding: [
        problem
          ? {
              system: CONDITION_CATEGORY_SYSTEM,
              code: "problem-list-item",
              display: "Problem List Item",
            }
          : {
              system: CONDITION_CATEGORY_SYSTEM,
              code: "encounter-diagnosis",
              display: "Encounter Diagnosis",
            },
      ],
    },
  ];
}
