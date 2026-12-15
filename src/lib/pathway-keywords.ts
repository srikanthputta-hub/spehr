/**
 * Free-text pathway keywords for the boards (nursing board pills, lab board mock panels), until a coded
 * board_pill use replaces them. The diagnoses in the data say "Hyperglycemic Crisis (Type 2 Diabetes)", never "DKA",
 * so the DKA pill matched nothing; this recognises how a hyperglycaemic crisis is actually written.
 */
const HYPERGLYCEMIC_CRISIS =
  /dka|ketoacidosis|hyperglyc(a)?emic crisis|hyperosmolar( hyperglyc(a)?emic| non-?ketotic)?/;

/** True when a diagnosis text names DKA, ketoacidosis, a hyperglycaemic crisis or a hyperosmolar state. Pure. */
export function mentionsHyperglycemicCrisis(dx: string | null | undefined): boolean {
  return HYPERGLYCEMIC_CRISIS.test(String(dx ?? "").toLowerCase());
}
