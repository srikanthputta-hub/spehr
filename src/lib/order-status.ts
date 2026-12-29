/**
 * What an order's status means, in one place. The same word is stored in several spellings ("Ordered", "ORDERED"), and
 * a screen that keeps its own list counts other orders than the next one. The lists are for queries (`.in("status", …)`),
 * the functions for rows already read.
 */

export const MED_STATUSES = {
  /** Waits for a pharmacist's verification. A held order does not: a safety alert decides it. */
  waiting: [
    "Ordered",
    "ORDERED",
    "Pending",
    "PENDING",
    "Pending Verification",
    "PENDING_VERIFICATION",
    "PENDING_PHARMACY",
  ],
  held: ["HELD_SAFETY_REVIEW"],
  /** Verified and on its way to the patient. */
  approved: ["Approved", "APPROVED"],
  dispensed: ["Dispensed", "DISPENSED"],
  given: ["Administered", "ADMINISTERED"],
  rejected: ["Rejected", "REJECTED", "REJECTED_SAFETY_ALERT"],
} as const;

export const LAB_STATUSES = {
  /** No specimen yet. */
  waiting: [
    "Ordered",
    "ORDERED",
    "Pending",
    "PENDING",
    "Pending Collection",
    "PENDING COLLECTION",
    "PENDING_COLLECTION",
  ],
  /** Collected, no result yet. */
  active: ["Processing", "PROCESSING"],
  resulted: [
    "Reported",
    "REPORTED",
    "Resulted",
    "RESULTED",
    "Completed",
    "COMPLETED",
    "Final",
    "FINAL",
  ],
} as const;

export const RAD_STATUSES = {
  waiting: ["ordered", "Ordered", "ORDERED", "pending", "Pending", "PENDING"],
  resulted: ["reported", "Reported", "REPORTED", "completed", "Completed", "COMPLETED"],
} as const;

type Groups = Record<string, readonly string[]>;

function stateIn<G extends Groups>(groups: G, status: string | null | undefined): keyof G | null {
  const s = (status ?? "").trim().toUpperCase();
  if (!s) return null;
  for (const key of Object.keys(groups) as (keyof G)[])
    if (groups[key].some((v) => v.toUpperCase() === s)) return key;
  return null;
}

export type MedOrderState = keyof typeof MED_STATUSES;
export type LabOrderState = keyof typeof LAB_STATUSES;
export type RadOrderState = keyof typeof RAD_STATUSES;

/** Null: none of these, e.g. cancelled. */
export const medOrderState = (status: string | null | undefined): MedOrderState | null =>
  stateIn(MED_STATUSES, status);
export const labOrderState = (status: string | null | undefined): LabOrderState | null =>
  stateIn(LAB_STATUSES, status);
export const radOrderState = (status: string | null | undefined): RadOrderState | null =>
  stateIn(RAD_STATUSES, status);

/** The only orders a pharmacist may verify: never one that is held, rejected, dispensed or already given. */
export const canVerify = (status: string | null | undefined): boolean =>
  medOrderState(status) === "waiting";

const MED_LABEL: Record<MedOrderState, string> = {
  waiting: "Pending Verification",
  held: "On hold for safety review",
  approved: "Approved",
  dispensed: "Dispensed",
  given: "Administered",
  rejected: "Rejected",
};

/** The status in words; one nobody listed is shown as stored. */
export function medStatusLabel(status: string | null | undefined): string {
  const s = (status ?? "").trim();
  if (/^ordered$/i.test(s)) return "Ordered";
  if (/^rejected_safety_alert$/i.test(s)) return "Rejected (Safety Alert)";
  const state = medOrderState(s);
  return state ? MED_LABEL[state] : s || "Not recorded";
}
