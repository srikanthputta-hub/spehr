/** Medication orders in words: where each stands, when it was given and why one is held. Pure. */
import { formatDateTime } from "@/lib/format";
import type { AlertRow, GivenDoseRow, MedOrderRow } from "../types";

export type MedState = "active" | "awaiting" | "held" | "rejected" | "stopped" | "home";

const norm = (s: string | null) =>
  (s ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");

export function medState(status: string | null): MedState {
  const s = norm(status);
  if (s === "HOME_MEDICATION") return "home";
  if (s === "ADMINISTERED") return "active";
  if (s.startsWith("HELD")) return "held";
  if (/^(REJECT|DENIED|REFUSED)/.test(s)) return "rejected";
  if (/^(CANCEL|DISCONTINU|STOPPED|VOID|ENTERED_IN_ERROR|EXPIRED)/.test(s)) return "stopped";
  return "awaiting";
}

/** Where an order stands. A drug stopped after its first dose keeps the status "Administered"; it is still stopped. */
export const orderState = (m: Pick<MedOrderRow, "status" | "stopped_at">): MedState => {
  const state = medState(m.status);
  return state === "active" && m.stopped_at ? "stopped" : state;
};

const STATUS_TEXT: Record<string, string> = {
  HELD_SAFETY_REVIEW: "Held for safety review",
  REJECTED_SAFETY_ALERT: "Rejected: safety alert",
  PENDING_VERIFICATION: "Awaiting pharmacist verification",
  PENDING_PHARMACY: "Awaiting pharmacy",
  HOME_MEDICATION: "Home medication",
  APPROVED: "Verified, ready to give",
  DISPENSED: "Dispensed, not yet given",
  ORDERED: "Ordered, not yet verified",
};
export const statusText = (status: string | null) =>
  STATUS_TEXT[norm(status)] ?? (status?.trim() || "Status not recorded");

/** The status of an order in words, saying when it was stopped. */
export const orderStatusText = (m: Pick<MedOrderRow, "status" | "stopped_at" | "stopped_by">) =>
  orderState(m) === "stopped" && m.stopped_at
    ? `Stopped ${formatDateTime(m.stopped_at)}${m.stopped_by ? ` by ${m.stopped_by}` : ""}`
    : statusText(m.status);

export const medName = (m: {
  medication_name: string | null;
  drug_name: string | null;
  medication: string | null;
}) => m.medication_name ?? m.drug_name ?? m.medication ?? "Unnamed medication";

const ms = (s: string | null | undefined) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? null : t;
};

/** Every recorded dose of an order, oldest first. */
export function givenTimes(m: MedOrderRow, repeats: GivenDoseRow[] | null): number[] {
  if (medState(m.status) !== "active") return [];
  return [
    ms(m.administered_at),
    ...(repeats ?? []).filter((r) => r.medication_order_id === m.id).map((r) => ms(r.given_at)),
  ]
    .filter((t): t is number => t !== null)
    .sort((a, b) => a - b);
}

/** The safety alert behind a held or rejected order: linked by order, else the newest that names the drug. */
export function alertFor(m: MedOrderRow, alerts: AlertRow[]): AlertRow | null {
  const linked = alerts.find((a) => a.medication_order_id === m.id);
  if (linked) return linked;
  const name = medName(m).toLowerCase();
  return (
    alerts.find(
      (a) =>
        !a.medication_order_id && [a.drug, a.drug_b].some((d) => (d ?? "").toLowerCase() === name),
    ) ?? null
  );
}

/** The sentence a person needs from an alert, without the rule and value-set references appended for audit. */
export function alertReason(a: Pick<AlertRow, "family" | "kind">): string {
  const text = (a.family ?? "")
    .replace(/\s*·\s*Value Sets:[\s\S]*$/, "")
    .replace(/\s*\[[\w-]+:[^\]]*\]\s*(\([^)]*\))?\s*$/, "")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
  return text || a.kind;
}

/** Orders a nurse acts on first, then the ones that will not be given; home medications are listed on their own. */
export function marSections(meds: MedOrderRow[]): {
  stopped: MedOrderRow[];
  current: MedOrderRow[];
  home: MedOrderRow[];
} {
  const of = (...s: MedState[]) => meds.filter((m) => s.includes(orderState(m)));
  return {
    current: [...of("held"), ...of("awaiting"), ...of("active")],
    stopped: of("rejected", "stopped"),
    home: of("home"),
  };
}
