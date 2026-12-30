/** Open work for one patient, from what is already in the chart. Pure. */
import { criticalDueAt, firstDoseDue, orderStage, type CriticalResult } from "@/lib/worklists";
import { dosesFor, medName, nextDue, orderState, statusText } from "./mar";
import { testStatus } from "./orders";
import type { AlertRow, GivenDoseRow, LabRow, MedOrderRow, RadRow } from "../types";

export interface ChartTask {
  id: string;
  title: string;
  detail: string;
  /** When it is due, in ms; null when it is simply open. */
  due: number | null;
  urgent: boolean;
  /** The section that deals with it. */
  anchor: string;
}

/** A stored result usually starts with its test's name, which is then not said twice. */
const resultLine = (r: CriticalResult) => {
  const [name, text] = [r.test_name ?? "", r.result_text ?? ""];
  return text.toLowerCase().startsWith(name.toLowerCase()) ? text : `${name} ${text}`.trim();
};

/** Doses calculated to fall due within this time are listed. */
export const LOOK_AHEAD_MS = 4 * 3_600_000;
const DONE = /^(reported|resulted|completed|final|cancell?ed|rejected|entered.in.error)$/i;

export function buildTasks(input: {
  meds: MedOrderRow[];
  repeats: GivenDoseRow[] | null;
  alerts: AlertRow[];
  labs: LabRow[];
  imaging: RadRow[];
  /** Critical results of this patient that nobody has acknowledged. */
  criticals: CriticalResult[];
  now: number;
  discharged: boolean;
}): ChartTask[] {
  if (input.discharged) return [];
  const ctx = { repeats: input.repeats, alerts: input.alerts, stop: null };
  const out: ChartTask[] = input.criticals.map((r) => ({
    id: `critical-${r.result_id}`,
    title: `Acknowledge critical result: ${resultLine(r)}`,
    detail: "Read it back on the Worklists page",
    due: criticalDueAt(r),
    urgent: true,
    anchor: r.result_kind === "lab" ? "results" : "imaging",
  }));
  for (const m of input.meds) {
    const state = orderState(m);
    const name = medName(m);
    const line = [m.dose, m.route, m.frequency].filter(Boolean).join(" · ");
    if (state === "held")
      out.push({
        id: `held-${m.id}`,
        title: `Review held order: ${name}`,
        detail: statusText(m.status),
        due: null,
        urgent: true,
        anchor: "mar",
      });
    else {
      // An order that is ready to give has a due time below, unless it is given as needed.
      if (state === "awaiting" && (orderStage(m.status) !== "ready" || firstDoseDue(m) === null))
        out.push({
          id: `wait-${m.id}`,
          title: name,
          detail: [statusText(m.status), line].filter(Boolean).join(" · "),
          due: firstDoseDue(m),
          urgent: false,
          anchor: "mar",
        });
      const passed = dosesFor(m, input.now, input.now, ctx).filter(
        (d) => d.state === "not-charted",
      );
      if (passed.length > 0)
        out.push({
          id: `check-${m.id}`,
          title: `Check ${name}: ${passed.length === 1 ? "a calculated dose is" : `${passed.length} calculated doses are`} not charted`,
          detail: line,
          due: passed[passed.length - 1].t,
          urgent: false,
          anchor: "mar",
        });
      const due = nextDue(m, input.now, ctx);
      if (due !== null && due <= input.now + LOOK_AHEAD_MS)
        out.push({
          id: `due-${m.id}`,
          title: `Give ${name}`,
          detail: line,
          due,
          urgent: false,
          anchor: "mar",
        });
    }
  }
  for (const l of input.labs)
    if (!DONE.test(l.status ?? ""))
      out.push({
        id: `lab-${l.id}`,
        title: `Result pending: ${l.test_type ?? "laboratory test"}`,
        detail: testStatus(l.status),
        due: null,
        urgent: false,
        anchor: "order-list",
      });
  for (const i of input.imaging)
    if (!DONE.test(i.status ?? ""))
      out.push({
        id: `rad-${i.id}`,
        title: `Report pending: ${i.exam_type ?? "imaging"}`,
        detail: testStatus(i.status),
        due: null,
        urgent: false,
        anchor: "imaging",
      });
  return out.sort(
    (a, b) => Number(b.urgent) - Number(a.urgent) || (a.due ?? Infinity) - (b.due ?? Infinity) || 0,
  );
}
