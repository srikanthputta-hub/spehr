/**
 * The rules behind the clinical worklists, as pure functions: when something is due, what may be given, what a
 * read-back must contain, which checks a discharge needs, and the wording of a shift handoff. Reading and writing is in
 * worklist-data.ts.
 */
import { formatDateTime } from "./format";
import { FLAG_TEXT, VITAL_INFO, vitalFlag, vitalValue, type VitalKey } from "./vitals";
import type { VitalsReading } from "./vitals";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/* ---------------------------------------------- due times ---------------------------------------------- */

export function durationText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / MINUTE));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h === 0 ? `${m} min` : `${h} h ${String(m).padStart(2, "0")} min`;
}

export interface DueState {
  overdue: boolean;
  /** Says it in words, so the meaning never depends on colour. */
  label: string;
}

export function dueState(dueAt: number, now: number): DueState {
  if (now > dueAt) return { overdue: true, label: `Overdue by ${durationText(now - dueAt)}` };
  const left = dueAt - now;
  return { overdue: false, label: left < MINUTE ? "Due now" : `Due in ${durationText(left)}` };
}

/* ------------------------------------------- critical results ------------------------------------------- */

/** A critical result is acknowledged within this many minutes of being reported. */
export const CRITICAL_ACK_MINUTES = 30;

export interface CriticalResult {
  result_kind: "lab" | "imaging";
  result_id: string;
  mrn: string;
  patient_name: string;
  room: string | null;
  patient_status: string | null;
  facility_name: string | null;
  department: string | null;
  test_name: string | null;
  result_text: string | null;
  reference_range: string | null;
  resulted_at: string;
}

export const isAdmitted = (status: string | null | undefined) =>
  (status ?? "").trim().toLowerCase() === "admitted";

export const criticalDueAt = (r: Pick<CriticalResult, "resulted_at">) =>
  Date.parse(r.resulted_at) + CRITICAL_ACK_MINUTES * MINUTE;

export function criticalCounts(results: CriticalResult[], now: number) {
  const admitted = results.filter((r) => isAdmitted(r.patient_status));
  return {
    open: admitted.length,
    overdue: admitted.filter((r) => now > criticalDueAt(r)).length,
    afterDischarge: results.length - admitted.length,
  };
}

const NUMBER = /\d+(?:\.\d+)?/g;
/** A value on its own: the 40 of "CO2 40 mmol/L", not the 2 that belongs to the name of the test. */
const VALUE = /(?:^|\s)[<>=-]*(\d+(?:\.\d+)?)(?=$|[\s*%/])/;

/**
 * What is wrong with a read-back, or null. The point of reading back is catching a misheard value, so a laboratory
 * read-back must repeat every value; an imaging one must say what was found.
 */
export function readBackProblem(
  r: Pick<CriticalResult, "result_kind" | "result_text">,
  text: string,
): string | null {
  const said = text.trim();
  if (!said) return "Enter the read-back.";
  if (r.result_kind === "imaging")
    return said.split(/\s+/).length < 3 ? "Repeat the finding in the read-back." : null;
  // A panel lists its critical values with commas between them.
  const missing = (r.result_text ?? "")
    .trim()
    .split(/,\s+/)
    .filter((value) => {
      const number = value.match(VALUE)?.[1];
      return number
        ? !(said.match(NUMBER) ?? []).some((n) => Number(n) === Number(number))
        : !said.toLowerCase().includes(value.toLowerCase());
    });
  return missing.length ? `The read-back must repeat the value (${missing.join(", ")}).` : null;
}

/* ------------------------------------------------ medication ------------------------------------------------ */

export interface MedOrder {
  id: string;
  mrn: string | null;
  patient_mrn: string | null;
  medication_name: string | null;
  drug_name: string | null;
  dose: string | null;
  route: string | null;
  frequency: string | null;
  status: string | null;
  created_at: string;
  administered_at: string | null;
  duration?: string | null;
  stopped_at?: string | null;
}
export interface OrderAlert {
  mrn: string;
  medication_order_id: string | null;
  drug: string;
  status: string;
}
export interface GivenDose {
  medication_order_id: string | null;
  given_at: string | null;
}

export type OrderStage =
  "ready" | "given" | "unverified" | "held" | "rejected" | "home" | "inactive";

/** Where an order stands. Anything not recognised is `unverified`, so it can never be given from a worklist. */
export function orderStage(status: string | null | undefined): OrderStage {
  const s = (status ?? "").trim().toUpperCase();
  if (s === "APPROVED" || s === "DISPENSED") return "ready";
  if (s === "ADMINISTERED") return "given";
  if (s === "HELD_SAFETY_REVIEW") return "held";
  if (s.startsWith("REJECTED")) return "rejected";
  if (s === "HOME MEDICATION") return "home";
  if (/^(CANCEL|DISCONTINU|DENIED|VOID|ENTERED IN ERROR|STOPPED)/.test(s)) return "inactive";
  return "unverified";
}

export type Schedule = { kind: "interval"; hours: number } | { kind: "once" } | { kind: "prn" };

/** Null when the text is not a frequency this list knows. */
export function parseFrequency(raw: string | null | undefined): Schedule | null {
  const f = (raw ?? "").trim().toUpperCase();
  if (/\bPRN\b|AS NEEDED/.test(f)) return { kind: "prn" };
  const q = f.match(/^(?:Q|EVERY )\s*(\d+)\s*(?:H|HR|HRS|HOURS)?$/);
  if (q && Number(q[1]) > 0) return { kind: "interval", hours: Number(q[1]) };
  if (/^(DAILY|QD|QHS|QAM|QPM|ONCE DAILY|NIGHTLY)$/.test(f)) return { kind: "interval", hours: 24 };
  if (/^(BID|TWICE DAILY)$/.test(f)) return { kind: "interval", hours: 12 };
  if (/^(TID|THREE TIMES DAILY)$/.test(f)) return { kind: "interval", hours: 8 };
  if (/^(QID|FOUR TIMES DAILY)$/.test(f)) return { kind: "interval", hours: 6 };
  if (/^(WEEKLY|QWEEK)$/.test(f)) return { kind: "interval", hours: 168 };
  // An infusion is started once; its running rate is not a list of doses.
  if (/^(ONCE|STAT|BOLUS|INFUSION|CONTINUOUS|ONE TIME|X1)$/.test(f)) return { kind: "once" };
  return null;
}

/** Has a course ("3 days", "24 hours") that began with the first dose run out? "2 doses" is counted elsewhere. Pure. */
export function courseEnded(
  duration: string | null | undefined,
  first: string | null | undefined,
  at: number,
): boolean {
  const m = /(\d+)\s*(hour|day|week)/i.exec(duration ?? "");
  const start = first ? Date.parse(first) : NaN;
  if (!m || Number.isNaN(start)) return false;
  const hours = { hour: 1, day: 24, week: 168 }[m[2].toLowerCase() as "hour" | "day" | "week"];
  return at >= start + Number(m[1]) * hours * HOUR;
}

/** The first dose is due this long after the order. */
export const FIRST_DOSE_MINUTES = 60;

/**
 * When the first dose of an order is due: the one rule for the nursing worklist and the chart's administration record.
 * Null once it is given, and for an order that is not to be given or is given only as needed. An order waiting for the
 * pharmacist has a time too, because the wait does not move it; it still cannot be given.
 */
export function firstDoseDue(o: {
  status: string | null;
  frequency: string | null;
  created_at: string | null;
  stopped_at?: string | null;
}): number | null {
  const stage = orderStage(o.status);
  if (o.stopped_at || (stage !== "ready" && stage !== "unverified")) return null;
  if (parseFrequency(o.frequency)?.kind === "prn") return null;
  const ordered = Date.parse(o.created_at ?? "");
  return Number.isNaN(ordered) ? null : ordered + FIRST_DOSE_MINUTES * MINUTE;
}

/** Does an order still ask for a dose at `at`? Not once it is stopped, its course is over or its last dose is given. */
export function wantsDoseAt(
  o: { stopped_at?: string | null; duration?: string | null; administered_at: string | null },
  /** Doses recorded so far, the first one included. */
  dosesGiven: number,
  at: number,
): boolean {
  if (o.stopped_at) return false;
  const doses = Number(/(\d+)\s*dose/i.exec(o.duration ?? "")?.[1] ?? Infinity);
  return dosesGiven < doses && !courseEnded(o.duration, o.administered_at, at);
}
/** A repeat dose may be given this long before it is due, not earlier. */
export const EARLY_DOSE_MINUTES = 60;
/** Repeat doses due later than this are counted, not listed. */
export const DOSE_HORIZON_HOURS = 4;

export interface DoseRow {
  /** Unique per dose, not per order. */
  key: string;
  orderId: string;
  mrn: string;
  medication: string;
  detail: string;
  /** The order status this row was built from; a write only succeeds if it still holds. */
  status: string;
  kind: "first" | "repeat";
  dueAt: number | null;
  /** The last dose recorded, and how many there were. */
  lastGivenAt: number | null;
  givenCount: number;
  /** Why it cannot be given now, or null. */
  blocked: string | null;
  /** Not a dose to give at all: held, rejected, a home medication, or not verified yet. */
  group: "due" | "later" | "unverified" | "not-for-administration";
}

const orderMrn = (o: Pick<MedOrder, "mrn" | "patient_mrn">) => o.patient_mrn ?? o.mrn ?? "";
const orderName = (o: MedOrder) => o.medication_name || o.drug_name || "Unnamed medication";

const STAGE_REASON: Partial<Record<OrderStage, string>> = {
  held: "Held for safety review",
  rejected: "Rejected, do not give",
  home: "Home medication, a record and not an order",
  unverified: "Waiting for pharmacist verification",
};

/**
 * One row per dose for a nurse station. A given order with a scheduled frequency yields its next dose, counted from
 * the last one recorded. An order whose safety alert is open, or was upheld, is never givable, whatever its status.
 */
export function buildDoses(
  orders: MedOrder[],
  alerts: OrderAlert[],
  given: GivenDose[],
  now: number,
): DoseRow[] {
  const lastGiven = new Map<string, number>();
  for (const g of given) {
    const t = g.given_at ? Date.parse(g.given_at) : NaN;
    if (!g.medication_order_id || Number.isNaN(t)) continue;
    lastGiven.set(g.medication_order_id, Math.max(t, lastGiven.get(g.medication_order_id) ?? 0));
  }
  const stopped = alerts.filter((a) => a.status === "Pending Review" || a.status === "Rejected");

  const rows: DoseRow[] = [];
  for (const o of orders) {
    const stage = orderStage(o.status);
    if (stage === "inactive" || (stage !== "given" && o.stopped_at)) continue;
    const mrn = orderMrn(o);
    const name = orderName(o);
    const schedule = parseFrequency(o.frequency);
    const alert = stopped.find((a) =>
      a.medication_order_id
        ? a.medication_order_id === o.id
        : a.mrn === mrn && a.drug.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    const base = {
      orderId: o.id,
      mrn,
      medication: name,
      detail: [o.dose, o.route, o.frequency].filter(Boolean).join(" · "),
      status: o.status ?? "",
      lastGivenAt: null,
      givenCount: 0,
    };

    if (stage === "given") {
      if (schedule && schedule.kind !== "interval") continue;
      const count = 1 + given.filter((g) => g.medication_order_id === o.id).length;
      const first = o.administered_at ? Date.parse(o.administered_at) : NaN;
      const last = Math.max(Number.isNaN(first) ? 0 : first, lastGiven.get(o.id) ?? 0);
      if (!schedule || !last) {
        if (!wantsDoseAt(o, count, now)) continue;
        rows.push({
          ...base,
          key: `${o.id}:next`,
          kind: "repeat",
          dueAt: null,
          lastGivenAt: last || null,
          givenCount: count,
          blocked: schedule
            ? "The time of the last dose is not recorded; check the chart"
            : "The frequency is not one this list can time; check the chart",
          group: "due",
        });
        continue;
      }
      const dueAt = last + schedule.hours * HOUR;
      if (!wantsDoseAt(o, count, dueAt)) continue;
      rows.push({
        ...base,
        key: `${o.id}:${dueAt}`,
        kind: "repeat",
        dueAt,
        lastGivenAt: last,
        givenCount: count,
        blocked: alert
          ? "Safety alert open or upheld"
          : now < dueAt - EARLY_DOSE_MINUTES * MINUTE
            ? `Too early: last dose ${durationText(now - last)} ago`
            : null,
        group: alert
          ? "not-for-administration"
          : dueAt - now > DOSE_HORIZON_HOURS * HOUR
            ? "later"
            : "due",
      });
      continue;
    }

    const reason = STAGE_REASON[stage] ?? (alert ? "Safety alert open or upheld" : null);
    rows.push({
      ...base,
      key: `${o.id}:first`,
      kind: "first",
      dueAt: firstDoseDue(o),
      blocked: reason,
      group:
        stage === "unverified" && !alert ? "unverified" : reason ? "not-for-administration" : "due",
    });
  }
  // Longest overdue first; doses without a time last.
  return rows.sort(
    (a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || (a.key < b.key ? -1 : 1),
  );
}

/**
 * The doses that can be recorded together: those of one patient only. Ticking a dose of somebody else starts a new
 * selection, so one confirmation can never cover two patients.
 */
export function toggleDose(selected: DoseRow[], dose: DoseRow): DoseRow[] {
  if (selected.some((d) => d.key === dose.key)) return selected.filter((d) => d.key !== dose.key);
  return [...selected.filter((d) => d.mrn === dose.mrn), dose];
}

/* --------------------------------------------------- tasks --------------------------------------------------- */

export interface TaskEvent {
  id: string;
  mrn: string;
  category: string;
  task_key: string;
  event: string;
  detail: string | null;
  actor: string;
  actor_role: string | null;
  created_at: string;
}

/**
 * The standing "done" for a task, or null. The latest event decides. Events from before `since` belong to an earlier
 * stay under the same MRN and do not count.
 */
export function standingDone(
  events: TaskEvent[],
  mrn: string,
  taskKey: string,
  since: string | null | undefined,
): TaskEvent | null {
  const from = since ? Date.parse(since) : -Infinity;
  let latest: TaskEvent | null = null;
  for (const e of events) {
    if (e.mrn !== mrn || e.task_key !== taskKey) continue;
    const at = Date.parse(e.created_at);
    if (at < from) continue;
    if (!latest || at > Date.parse(latest.created_at)) latest = e;
  }
  return latest?.event === "done" ? latest : null;
}

/** Shifts change at 07:00 and 19:00 UTC, the clock every screen shows. */
export function shiftStart(now: number): number {
  const d = new Date(now);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (now >= day + 19 * HOUR) return day + 19 * HOUR;
  return now >= day + 7 * HOUR ? day + 7 * HOUR : day - 5 * HOUR;
}

export interface TaskPatient {
  mrn: string;
  admission_time: string | null;
}
export interface TaskRow {
  id: string;
  mrn: string;
  key: string;
  label: string;
  hint: string;
  dueAt: number | null;
  done: TaskEvent | null;
  /** False for work that closes itself when the underlying order or alert moves on. */
  canMarkDone: boolean;
}

/** Targets, from the start of the shift (or of the stay, if later), from admission, and from the event. */
export const TASK_TARGETS = {
  perShiftHours: 2,
  oncePerStayHours: 4,
  specimenMinutes: 60,
  rapidMinutes: 15,
};

export function buildTasks(input: {
  patients: TaskPatient[];
  rules: Map<string, Array<{ key: string; label: string; dueHint: string }>>;
  events: TaskEvent[];
  specimens: Array<{ id: string; patient_mrn: string; test_type: string; created_at: string }>;
  rapidResponses: Array<{
    id: string;
    mrn: string;
    trigger_reason: string | null;
    created_at: string;
  }>;
  now: number;
}): TaskRow[] {
  const { patients, rules, events, specimens, rapidResponses, now } = input;
  const start = shiftStart(now);
  const rows: TaskRow[] = [];
  for (const p of patients) {
    const admitted = p.admission_time ? Date.parse(p.admission_time) : null;
    for (const t of rules.get(p.mrn) ?? []) {
      const perShift = /every shift|each shift|per shift/i.test(t.dueHint);
      const key = perShift ? `${t.key}@${new Date(start).toISOString()}` : t.key;
      rows.push({
        id: `${p.mrn}|${key}`,
        mrn: p.mrn,
        key,
        label: t.label,
        hint: t.dueHint,
        dueAt: perShift
          ? Math.max(start, admitted ?? 0) + TASK_TARGETS.perShiftHours * HOUR
          : admitted === null
            ? null
            : admitted + TASK_TARGETS.oncePerStayHours * HOUR,
        done: standingDone(events, p.mrn, key, p.admission_time),
        canMarkDone: true,
      });
    }
  }
  for (const s of specimens)
    rows.push({
      id: `specimen|${s.id}`,
      mrn: s.patient_mrn,
      key: `specimen:${s.id}`,
      label: `Collect specimen: ${s.test_type}`,
      hint: "Closes when the laboratory receives it",
      dueAt: Date.parse(s.created_at) + TASK_TARGETS.specimenMinutes * MINUTE,
      done: null,
      canMarkDone: false,
    });
  for (const r of rapidResponses)
    rows.push({
      id: `rapid|${r.id}`,
      mrn: r.mrn,
      key: `rapid:${r.id}`,
      label: "Rapid response review",
      hint: r.trigger_reason ?? "Early warning score",
      dueAt: Date.parse(r.created_at) + TASK_TARGETS.rapidMinutes * MINUTE,
      done: null,
      canMarkDone: false,
    });
  return rows.sort(
    (a, b) =>
      Number(!!a.done) - Number(!!b.done) ||
      (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) ||
      (a.id < b.id ? -1 : 1),
  );
}

/* ------------------------------------------------- discharge ------------------------------------------------- */

export const DISCHARGE_ITEMS = [
  {
    key: "medication_reconciliation",
    label: "Medication reconciliation done",
    help: "Home and inpatient medications compared, and the discharge list agreed.",
    detail: null,
  },
  {
    key: "pending_results",
    label: "Pending results reviewed",
    help: "Someone is named to follow up anything still pending.",
    detail: null,
  },
  {
    key: "follow_up",
    label: "Follow-up booked",
    help: null,
    detail: "With whom and when",
  },
  {
    key: "instructions",
    label: "Discharge instructions given",
    help: "Explained to the patient or carer, who repeated them back.",
    detail: null,
  },
] as const;

export type DischargeItemKey = (typeof DISCHARGE_ITEMS)[number]["key"];

export function dischargeChecks(
  events: TaskEvent[],
  mrn: string,
  admissionTime: string | null | undefined,
): Record<DischargeItemKey, TaskEvent | null> {
  const mine = events.filter((e) => e.category === "discharge");
  return Object.fromEntries(
    DISCHARGE_ITEMS.map((i) => [i.key, standingDone(mine, mrn, i.key, admissionTime)]),
  ) as Record<DischargeItemKey, TaskEvent | null>;
}

/** Everything that still stops the discharge, in words. Empty means it may go ahead. */
export function dischargeBlockers(
  checks: Record<DischargeItemKey, TaskEvent | null>,
  openCriticals: number,
): string[] {
  const out: string[] = [];
  if (openCriticals > 0)
    out.push(
      `${openCriticals} critical ${openCriticals === 1 ? "result is" : "results are"} not acknowledged`,
    );
  for (const i of DISCHARGE_ITEMS) if (!checks[i.key]) out.push(`${i.label}: not recorded`);
  return out;
}

/* --------------------------------------------------- handoff --------------------------------------------------- */

export interface SbarInput {
  age: number | null;
  sex: string | null;
  complaint: string;
  diagnosis: string | null;
  codeStatus: string;
  history: string | null;
  allergies: string;
  admitted: string;
  targetDischarge: string | null;
  vitals: VitalsReading | null;
  criticals: Array<{ text: string; due: DueState }>;
  pendingResults: string[];
  /** Open safety alerts and rapid responses. */
  alerts: string[];
  overdueDoses: string[];
  heldOrders: string[];
  openTasks: Array<{ label: string; due: DueState | null }>;
}
export interface Sbar {
  situation: string[];
  background: string[];
  assessment: string[];
  recommendation: string[];
}

const SBAR_VITALS: VitalKey[] = ["hr", "bp", "spo2", "rr", "temp"];

/** Only what the chart says, in handoff order. Recommendations are the open work, not clinical advice. */
export function buildSbar(p: SbarInput): Sbar {
  const who = [p.age ? `${p.age} y` : null, p.sex].filter(Boolean).join(" ");
  const abnormal: string[] = [];
  const vitals = p.vitals
    ? SBAR_VITALS.map((k) => {
        const flag = vitalFlag(p.vitals, k);
        const text = `${VITAL_INFO[k].label} ${vitalValue(p.vitals!, k)} ${VITAL_INFO[k].unit}`;
        if (!flag || flag === "normal") return text;
        abnormal.push(VITAL_INFO[k].label);
        return `${text} (${FLAG_TEXT[flag]})`;
      }).join(", ")
    : null;

  const recommendation = [
    ...p.criticals.map(
      (c) => `Acknowledge critical result with read-back: ${c.text} (${c.due.label})`,
    ),
    ...p.alerts.map((a) => `Review alert: ${a}`),
    ...p.overdueDoses.map((d) => `Give or document overdue dose: ${d}`),
    ...p.heldOrders.map((d) => `Do not give until released: ${d}`),
    ...p.openTasks.map((t) => (t.due ? `${t.label} (${t.due.label})` : t.label)),
    ...(abnormal.length ? [`Recheck ${abnormal.join(", ")}`] : []),
    ...(p.pendingResults.length ? [`Follow up pending: ${p.pendingResults.join(", ")}`] : []),
  ];
  return {
    situation: [
      `${who ? `${who}, ` : ""}${p.complaint || "no presenting complaint recorded"}`,
      `Code status: ${p.codeStatus}`,
    ],
    background: [
      `Diagnosis: ${p.diagnosis || "not recorded"}`,
      `Allergies: ${p.allergies}`,
      ...(p.history ? [`History: ${p.history}`] : []),
      `Admitted ${p.admitted}${p.targetDischarge ? `, target discharge ${p.targetDischarge}` : ""}`,
    ],
    assessment: [
      p.vitals
        ? `Vital signs at ${formatDateTime(p.vitals.at)}: ${vitals}`
        : "Vital signs: no reading",
      p.criticals.length
        ? `Critical results not acknowledged: ${p.criticals.map((c) => c.text).join("; ")}`
        : "No unacknowledged critical results",
      p.alerts.length ? `Active alerts: ${p.alerts.join("; ")}` : "No active alerts",
      p.pendingResults.length
        ? `Pending results (${p.pendingResults.length}): ${p.pendingResults.join(", ")}`
        : "No pending results",
    ],
    recommendation: recommendation.length ? recommendation : ["No open work recorded"],
  };
}
