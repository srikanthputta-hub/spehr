/**
 * A nurse's shift as patients by hour: every medicine, specimen and task of the worklists at its hour, with what was
 * already given or done. Nothing here is planned by hand; the times are those of worklists.ts.
 */
import {
  parseFrequency,
  shiftStart,
  wantsDoseAt,
  type DoseRow,
  type GivenDose,
  type MedOrder,
  type TaskRow,
} from "./worklists";

const HOUR = 3_600_000;
export const SHIFT_HOURS = 12;

export interface ShiftItem {
  id: string;
  kind: "medicine" | "specimen" | "task";
  /** Null for a dose given when needed, or work without a set time. */
  at: number | null;
  /** The medicine, test or task. */
  name: string;
  /** "10 mg · PO · Daily". */
  detail?: string;
  state:
    "given" | "done" | "due" | "overdue" | "unverified" | "held" | "when-needed" | "check-chart";
}
export interface ShiftRow {
  mrn: string;
  /** Everything late, whenever it was due, longest first. */
  overdue: ShiftItem[];
  /** One list for each hour of the shift, in time order: what was given or done, and what is still to come. */
  hours: ShiftItem[][];
  /** Doses when needed, orders on hold and work without a set time. */
  untimed: ShiftItem[];
}
export interface ShiftGrid {
  start: number;
  /** Start of each hour. */
  hours: number[];
  rows: ShiftRow[];
}

const time = (s: string | null | undefined) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? null : t;
};

function doseItems(d: DoseRow, o: MedOrder | undefined, end: number, now: number): ShiftItem[] {
  const base = {
    id: d.key,
    kind: "medicine" as const,
    name: d.medication,
    detail: d.detail,
    at: d.dueAt,
  };
  if (d.group === "not-for-administration")
    // A rejected or home medicine is no work for the shift; one on hold must be seen.
    return d.blocked?.startsWith("Held") || d.blocked?.startsWith("Safety")
      ? [{ ...base, at: null, state: "held" }]
      : [];
  if (d.dueAt === null) return [{ ...base, state: d.blocked ? "check-chart" : "when-needed" }];
  const overdue = now > d.dueAt;
  if (d.group === "unverified") return [{ ...base, state: "unverified" }];
  const items: ShiftItem[] = [{ ...base, state: overdue ? "overdue" : "due" }];
  // The doses after the next one, as the administration record counts them.
  const schedule = parseFrequency(o?.frequency);
  if (o && d.kind === "repeat" && schedule?.kind === "interval")
    for (let t = d.dueAt + schedule.hours * HOUR, n = d.givenCount + 1; t < end; n++) {
      if (!wantsDoseAt(o, n, t)) break;
      if (t > now) items.push({ ...base, id: `${d.key}+${n}`, at: t, state: "due" });
      t += schedule.hours * HOUR;
    }
  return items;
}

export function buildShift(input: {
  mrns: string[];
  orders: MedOrder[];
  given: GivenDose[];
  doses: DoseRow[];
  tasks: TaskRow[];
  now: number;
}): ShiftGrid {
  const { mrns, orders, given, doses, tasks, now } = input;
  const start = shiftStart(now);
  const end = start + SHIFT_HOURS * HOUR;
  const byId = new Map(orders.map((o) => [o.id, o]));
  const items = new Map<string, ShiftItem[]>(mrns.map((m) => [m, []]));
  const add = (mrn: string, list: ShiftItem[]) => items.get(mrn)?.push(...list);

  for (const d of doses) add(d.mrn, doseItems(d, byId.get(d.orderId), end, now));
  const gave = (o: MedOrder | undefined, at: number | null, id: string) => {
    if (!o || at === null) return;
    add(o.patient_mrn ?? o.mrn ?? "", [
      {
        id,
        kind: "medicine",
        at,
        name: o.medication_name || o.drug_name || "Unnamed medication",
        detail: [o.dose, o.route].filter(Boolean).join(" · "),
        state: "given",
      },
    ]);
  };
  for (const o of orders) gave(o, time(o.administered_at), `${o.id}:given`);
  for (const [i, g] of given.entries())
    gave(
      byId.get(g.medication_order_id ?? ""),
      time(g.given_at),
      `${g.medication_order_id}:given:${i}`,
    );
  for (const t of tasks) {
    const specimen = t.key.startsWith("specimen:");
    const doneAt = time(t.done?.created_at);
    add(t.mrn, [
      {
        id: t.id,
        kind: specimen ? "specimen" : "task",
        at: doneAt ?? t.dueAt,
        name: t.label.replace(/^Collect specimen: /, ""),
        state: t.done ? "done" : t.dueAt !== null && now > t.dueAt ? "overdue" : "due",
      },
    ]);
  }

  const rows = mrns.map((mrn): ShiftRow => {
    const mine = [...items.get(mrn)!].sort(
      (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || (a.name < b.name ? -1 : 1),
    );
    // An order nobody has verified yet can be late too.
    const late = (i: ShiftItem) =>
      i.state === "overdue" || (i.state === "unverified" && i.at !== null && i.at < now);
    return {
      mrn,
      overdue: mine.filter(late),
      hours: Array.from({ length: SHIFT_HOURS }, (_, h) =>
        mine.filter(
          (i) =>
            !late(i) && i.at !== null && i.at >= start + h * HOUR && i.at < start + (h + 1) * HOUR,
        ),
      ),
      untimed: mine.filter((i) => i.at === null),
    };
  });
  return { start, hours: Array.from({ length: SHIFT_HOURS }, (_, h) => start + h * HOUR), rows };
}
