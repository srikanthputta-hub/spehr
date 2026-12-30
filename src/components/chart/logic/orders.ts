/** The orders of an admission as a list: what is still open, and tests ordered together on one line. Pure. */
import type { ChartOrder } from "@/lib/order-chart";
import { orderState } from "./mar";
import type { LabRow, MedOrderRow, RadRow } from "../types";

export type OrderKind = ChartOrder["kind"];
export const ORDER_KINDS: { kind: OrderKind; title: string }[] = [
  { kind: "med", title: "Medications" },
  { kind: "lab", title: "Laboratory" },
  { kind: "imaging", title: "Imaging" },
];

/** The status of a laboratory or imaging order in the words a ward uses; one nobody listed is shown as stored. */
export function testStatus(status: string | null | undefined): string {
  const s = (status ?? "").trim();
  if (!s || /^(ordered|pending)/i.test(s)) return "Ordered";
  if (/^(reported|resulted|completed?|final)$/i.test(s)) return "Final";
  if (/process|progress|collected|reading/i.test(s)) return "In progress";
  if (/^cancel/i.test(s)) return "Cancelled";
  const words = s.replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
const isOpenTest = (status: string | null) =>
  !/^(reported|resulted|completed?|final|cancel|discontinu|reject|denied|void|stopped|entered.in.error)/i.test(
    (status ?? "").trim(),
  );

export interface OrderLine {
  key: string;
  kind: OrderKind;
  open: boolean;
  at: string | null;
  by: string | null;
  med?: MedOrderRow;
  /** Tests ordered at the same minute by the same person with the same status share a line. */
  labs?: LabRow[];
  scan?: RadRow;
}

const minute = (at: string | null | undefined) => (at ?? "").slice(0, 16);
const newestFirst = (a: OrderLine, b: OrderLine) =>
  (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0);

export function orderLines(meds: MedOrderRow[], labs: LabRow[], imaging: RadRow[]): OrderLine[] {
  const out: OrderLine[] = [];
  for (const m of meds) {
    const state = orderState(m);
    if (state === "home") continue;
    const open = state === "held" || state === "awaiting" || state === "active";
    out.push({
      key: `med-${m.id}`,
      kind: "med",
      open,
      at: m.created_at,
      by: m.ordering_physician,
      med: m,
    });
  }
  const together = new Map<string, OrderLine>();
  for (const l of labs) {
    const at = l.ordered_at ?? l.created_at;
    const open = isOpenTest(l.status);
    // An open test can be stopped by itself, so it keeps its own line.
    const key = open ? l.id : [minute(at), l.ordered_by, testStatus(l.status)].join("|");
    const line = together.get(key);
    if (line) line.labs!.push(l);
    else
      together.set(key, { key: `lab-${l.id}`, kind: "lab", open, at, by: l.ordered_by, labs: [l] });
  }
  out.push(...together.values());
  for (const i of imaging)
    out.push({
      key: `imaging-${i.id}`,
      kind: "imaging",
      open: isOpenTest(i.status),
      at: i.ordered_at ?? i.created_at,
      by: i.requested_by,
      scan: i,
    });
  return out.sort(newestFirst);
}
