/**
 * FHIR R4 status of an order as the partner systems must see it. Shared by the outbound poll (Deno) and the browser's
 * bundle builder. Pure.
 */
const word = (status: string | null | undefined) => (status ?? "").trim().toLowerCase();

export const isCancelledStatus = (status: string | null | undefined): boolean =>
  /^(cancel|discontinu|void|entered in error)/.test(word(status));

/** ServiceRequest.status of a laboratory or imaging order: a cancelled one is revoked, never left active. */
export const serviceRequestStatus = (
  status: string | null | undefined,
  hasResult: boolean,
): "active" | "completed" | "revoked" =>
  isCancelledStatus(status) ? "revoked" : hasResult ? "completed" : "active";

/** Observation.status of a laboratory order. */
export const labObservationStatus = (
  status: string | null | undefined,
  hasResult: boolean,
): "final" | "registered" | "cancelled" =>
  isCancelledStatus(status)
    ? "cancelled"
    : hasResult || /^(resulted|reported)$/.test(word(status))
      ? "final"
      : "registered";

/** MedicationRequest.status. An order held by the safety gate is on hold: nobody downstream may act on it. */
export function medicationRequestStatus(status: string | null | undefined): string {
  const s = word(status);
  if (/^(administered|completed|given)$/.test(s)) return "completed";
  if (s.includes("rejected") || /^(stopped|discontinued)$/.test(s)) return "stopped";
  if (/^(held|on-hold)/.test(s)) return "on-hold";
  if (s.startsWith("cancel")) return "cancelled";
  if (/^(entered in error|void)/.test(s)) return "entered-in-error";
  return /^(draft|pending)/.test(s) ? "draft" : "active";
}

/**
 * Two orders of one test share a FHIR id, and only the first of them is sent: one that stands goes before one that was
 * cancelled, so a later cancelled repeat does not revoke a result. Keeps the order otherwise. Pure.
 */
export const cancelledLast = <T extends { status?: string | null }>(rows: T[]): T[] => [
  ...rows.filter((r) => !isCancelledStatus(r.status)),
  ...rows.filter((r) => isCancelledStatus(r.status)),
];
