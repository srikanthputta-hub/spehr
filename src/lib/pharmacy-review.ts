/**
 * The pharmacist's decision on a medication order. Only an order that waits for verification can be decided here, the
 * write is guarded on the status the pharmacist saw, and what is reported is the status the database returned: its
 * safety gate can hold or reject an order in the same write that approves it.
 */
import { supabase } from "@/integrations/supabase/client";
import { isReason } from "@/lib/order-basket";
import { canVerify, medOrderState, medStatusLabel } from "@/lib/order-status";

export interface ReviewOrder {
  id: string;
  mrn: string | null;
  patient_mrn?: string | null;
  drug_name: string | null;
  medication_name?: string | null;
  status: string | null;
  facility_name?: string | null;
}

export const orderMrn = (o: Pick<ReviewOrder, "mrn" | "patient_mrn"> | null | undefined) =>
  o?.patient_mrn ?? o?.mrn ?? null;

export const orderDrug = (o: Pick<ReviewOrder, "drug_name" | "medication_name">): string =>
  o.drug_name?.trim() || o.medication_name?.trim() || "Drug name not recorded";

export interface HeldAlert {
  kind: string;
  drug?: string | null;
  drug_b?: string | null;
  allergy_name?: string | null;
  family?: string | null;
}

/** Why an order is on hold, in a sentence: the alert's own text without the rule and value set codes kept for audit. */
export function heldReason(a: HeldAlert): string {
  const text = (a.family ?? "")
    .replace(/\s*·\s*Value Sets:[\s\S]*$/, "")
    .replace(/\s*\[[\w-]+:[^\]]*\]\s*(\([^)]*\))?\s*$/, "")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
  if (text) return text;
  if (a.allergy_name)
    return `${a.kind}: ${a.drug ?? "this drug"} and the ${a.allergy_name} allergy`;
  if (a.drug_b) return `${a.kind}: ${a.drug ?? "this drug"} with ${a.drug_b}`;
  return a.kind;
}

export interface ReviewOutcome {
  /** The order's status as the database returned it. */
  status: string;
  tone: "success" | "info" | "warning";
  title: string;
  description: string;
}

/** What to tell the pharmacist. Pure: from the status that came back, never from the one that was asked for. */
export function reviewOutcome(
  asked: "approve" | "reject",
  status: string,
  drug: string,
): Omit<ReviewOutcome, "status"> {
  const state = medOrderState(status);
  if (asked === "approve" && state === "approved")
    return {
      tone: "success",
      title: "Verified and released to the MAR",
      description: `${drug} is now ${medStatusLabel(status)}.`,
    };
  if (asked === "reject" && state === "rejected")
    return {
      tone: "info",
      title: "Order rejected",
      description: `${drug} will not reach the MAR. The prescriber has to order again.`,
    };
  if (state === "held")
    return {
      tone: "warning",
      title: "Not released: held for safety review",
      description: `A safety rule put ${drug} on hold. The alert has to be decided first.`,
    };
  if (state === "rejected")
    return {
      tone: "warning",
      title: "Not released: rejected by a safety rule",
      description: `${drug} is ${medStatusLabel(status)}.`,
    };
  return {
    tone: "warning",
    title: `The order was not ${asked === "approve" ? "approved" : "rejected"}`,
    description: `${drug} is ${medStatusLabel(status)}.`,
  };
}

export class OrderMovedOn extends Error {}

/** Writes the decision only if the order still has the status the pharmacist saw. Returns its status afterwards. */
async function decide(o: ReviewOrder, row: Record<string, unknown>): Promise<string> {
  if (!canVerify(o.status))
    throw new Error(
      `${orderDrug(o)} is ${medStatusLabel(o.status)} and cannot be decided from this screen.`,
    );
  const { data, error } = await supabase
    .from("medication_orders")
    .update(row as never)
    .eq("id", o.id)
    .eq("status", o.status!)
    .select("id, status");
  if (error) throw new Error(error.message);
  if (!data?.length)
    throw new OrderMovedOn(`${orderDrug(o)} was changed by someone else. Nothing was written.`);
  return data[0].status ?? "";
}

export async function approveOrder(o: ReviewOrder, pharmacist: string): Promise<ReviewOutcome> {
  const status = await decide(o, {
    status: "Approved",
    approved_at: new Date().toISOString(),
    verified_by: pharmacist,
  });
  const outcome = { status, ...reviewOutcome("approve", status, orderDrug(o)) };
  if (medOrderState(status) === "approved") return outcome;
  // The gate stopped the order but kept the verification written with it; an order on hold was verified by nobody.
  const { error } = await supabase
    .from("medication_orders")
    .update({ approved_at: null, verified_by: null } as never)
    .eq("id", o.id)
    .eq("status", status);
  if (error) outcome.description += ` The verification mark could not be removed: ${error.message}`;
  return outcome;
}

/** There is no column for the reason, so it is kept where order changes keep theirs (order-changes.ts). */
export async function rejectOrder(
  o: ReviewOrder,
  pharmacist: string,
  reason: string,
  patientName: string | null,
): Promise<ReviewOutcome> {
  const why = reason.trim();
  if (!isReason(why)) throw new Error("Give a reason in words to reject an order.");
  const status = await decide(o, { status: "REJECTED" });
  const outcome: ReviewOutcome = { status, ...reviewOutcome("reject", status, orderDrug(o)) };
  if (medOrderState(status) !== "rejected") return outcome;
  const { error } = await supabase.from("cds_overrides").insert({
    mrn: orderMrn(o),
    alert_type: "Order rejected",
    severity: "info",
    drug_name: orderDrug(o),
    reason: why,
    physician_name: pharmacist,
    decision: "Rejected",
    patient_name: patientName,
    facility_name: o.facility_name ?? null,
  } as never);
  if (error)
    return {
      ...outcome,
      tone: "warning",
      title: "Order rejected, but the reason was not saved",
      description: error.message,
    };
  return outcome;
}
