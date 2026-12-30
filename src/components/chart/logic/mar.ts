/**
 * Medication administration record: one row per order, with what was given and what the ordered frequency makes due.
 *
 * The first dose is recorded on the order and every later one in mar_logs. There is no stored schedule, so due times are
 * CALCULATED from the frequency, counted from the last dose recorded, and the first dose is due an hour after the
 * order: the rules of the nursing worklist (lib/worklists.ts), so the two always agree. A calculated time that has
 * passed with nothing charted is "not charted", which is not the same as missed. As-needed orders have no calculated
 * times; single and continuous ones have only the first.
 */
import { firstDoseDue, orderStage, wantsDoseAt } from "@/lib/worklists";
import { formatCellTime, formatDateTime } from "@/lib/format";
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
  ADMINISTERED: "Active",
};
export const statusText = (status: string | null) =>
  STATUS_TEXT[norm(status)] ?? (status?.trim() || "Status not recorded");

/**
 * The status of an order in words, saying when it was stopped. A drug whose doses go on is active: it is each dose that
 * is given, not the order.
 */
export const orderStatusText = (
  m: Pick<MedOrderRow, "status" | "stopped_at" | "stopped_by"> & { frequency?: string | null },
) => {
  const state = orderState(m);
  if (state === "stopped" && m.stopped_at)
    return `Stopped ${formatDateTime(m.stopped_at)}${m.stopped_by ? ` by ${m.stopped_by}` : ""}`;
  if (state === "active" && parseFrequency(m.frequency ?? null).kind === "once") return "Given";
  return statusText(m.status);
};

export const medName = (m: {
  medication_name: string | null;
  drug_name: string | null;
  medication: string | null;
}) => m.medication_name ?? m.drug_name ?? m.medication ?? "Unnamed medication";

export type Frequency =
  | { kind: "every"; hours: number }
  | { kind: "once" }
  | { kind: "prn" }
  | { kind: "continuous" }
  | { kind: "unknown" };

const EVERY: Record<string, number> = {
  DAILY: 24,
  QD: 24,
  QAM: 24,
  QPM: 24,
  QHS: 24,
  NIGHTLY: 24,
  BID: 12,
  TID: 8,
  QID: 6,
  WEEKLY: 168,
};

export function parseFrequency(raw: string | null): Frequency {
  const f = (raw ?? "").trim().toUpperCase();
  if (!f) return { kind: "unknown" };
  if (/\bPRN\b|AS NEEDED/.test(f)) return { kind: "prn" };
  if (/^(ONCE|X1|STAT|BOLUS|ONE TIME|SINGLE DOSE)\b/.test(f)) return { kind: "once" };
  if (/INFUSION|CONTINUOUS/.test(f)) return { kind: "continuous" };
  const q = f.match(/^(?:Q|EVERY)\s*(\d+)\s*(?:H|HR|HRS|HOURS?)\b/);
  if (q && Number(q[1]) > 0) return { kind: "every", hours: Number(q[1]) };
  const word = f.replace(/^(ONCE|EVERY) (DAY|DAILY)$/, "DAILY").match(/^[A-Z]+/)?.[0] ?? "";
  return EVERY[word] ? { kind: "every", hours: EVERY[word] } : { kind: "unknown" };
}

export type DoseState =
  "given" | "due" | "not-charted" | "unverified" | "awaiting" | "held" | "rejected" | "stopped";
export interface Dose {
  t: number;
  state: DoseState;
}

const HOUR = 3_600_000;
/** How long after a calculated time a dose still counts as due rather than not charted. */
export const GRACE_MS = HOUR;
/** Upper bound on calculated doses, whatever the frequency and window. */
const MAX_DOSES = 400;

const ms = (s: string | null | undefined) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? null : t;
};

export interface DoseContext {
  /** Repeat doses on file for the patient; null when they could not be read, and then nothing is calculated. */
  repeats: GivenDoseRow[] | null;
  alerts: AlertRow[];
  /** Discharge time: nothing is due after it. */
  stop: number | null;
}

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

/** An open or upheld safety alert on an order. No further dose may be given while there is one. */
export const blockingAlert = (m: MedOrderRow, alerts: AlertRow[]) =>
  alertFor(
    m,
    alerts.filter((a) => a.status === "Pending Review" || a.status === "Rejected"),
  );

/** Every dose event of an order up to `until`. */
export function dosesFor(m: MedOrderRow, now: number, until: number, ctx: DoseContext): Dose[] {
  const { repeats, stop } = ctx;
  const state = medState(m.status);
  const ordered = ms(m.created_at);
  if (state === "home") return [];
  if (state === "awaiting") {
    const due = firstDoseDue(m);
    if (blockingAlert(m, ctx.alerts))
      return ordered === null ? [] : [{ t: ordered, state: "held" }];
    // As needed: no time to show it at but the order's own.
    if (due === null) return ordered === null ? [] : [{ t: ordered, state }];
    if (due > until || (stop !== null && due > stop)) return [];
    if (orderStage(m.status) !== "ready") return [{ t: due, state: "unverified" }];
    return [{ t: due, state: due + GRACE_MS < now ? "not-charted" : "due" }];
  }
  if (state !== "active") return ordered === null ? [] : [{ t: ordered, state }];
  const given = givenTimes(m, repeats);
  if (given.length === 0) return [];
  const out: Dose[] = given.map((t) => ({ t, state: "given" }));
  const stoppedAt = ms(m.stopped_at);
  if (stoppedAt !== null) return [...out, { t: stoppedAt, state: "stopped" }];
  if (repeats === null || blockingAlert(m, ctx.alerts)) return out;
  const last = given[given.length - 1];
  const f = parseFrequency(m.frequency);
  if (f.kind !== "every") return out;
  const end = stop === null ? until : Math.min(until, stop);
  for (let i = 1; i < MAX_DOSES; i++) {
    const t = last + i * f.hours * HOUR;
    if (t > end || !wantsDoseAt(m, given.length + i - 1, t)) break;
    out.push({ t, state: t + GRACE_MS < now ? "not-charted" : "due" });
  }
  return out;
}

export interface MarGrid {
  /** Start of each column. */
  slots: number[];
  colMs: number;
  end: number;
}

/** `columns` columns of `colHours`, on the clock, the one holding `now` three quarters across; `page` steps by half. */
export function marGrid(now: number, colHours: number, columns: number, page = 0): MarGrid {
  const colMs = colHours * HOUR;
  const nowCol = Math.floor(now / colMs) * colMs;
  const start = nowCol - Math.floor(columns * 0.7) * colMs + page * Math.floor(columns / 2) * colMs;
  const slots = Array.from({ length: columns }, (_, i) => start + i * colMs);
  return { slots, colMs, end: start + columns * colMs };
}

export type MarKind = "scheduled" | "prn" | "continuous";
/** Which part of the record an order belongs to. A frequency nobody can read still needs giving, so it is scheduled. */
export const marKind = (m: Pick<MedOrderRow, "frequency">): MarKind => {
  const { kind } = parseFrequency(m.frequency);
  return kind === "prn" || kind === "continuous" ? kind : "scheduled";
};

/** A dose waits to be given now or within the hour, or its time passed with nothing charted. */
export const isDueNow = (doses: Dose[], now: number) =>
  doses.some(
    (d) => ["due", "not-charted", "unverified"].includes(d.state) && d.t <= now + GRACE_MS,
  );

/** Who gave the dose at `t`; null when nobody is recorded. */
export function givenBy(m: MedOrderRow, repeats: GivenDoseRow[] | null, t: number): string | null {
  const repeat = (repeats ?? []).find(
    (r) => r.medication_order_id === m.id && ms(r.given_at) === t,
  );
  return (
    (repeat ? repeat.given_by : ms(m.administered_at) === t ? m.administered_by : null) ?? null
  );
}

/** "Sarah Jenkins, RN, BSN" as "SJ"; "" for no name. */
export const initials = (name: string | null) =>
  (name ?? "")
    .split(",")[0]
    .replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, "")
    .split(/\s+/)
    .map((w) => w.match(/\p{L}/u)?.[0]?.toUpperCase() ?? "")
    .join("")
    .slice(0, 3);

/** The doses of each column; anything outside the grid is left out. */
export function slotDoses(doses: Dose[], grid: MarGrid): Dose[][] {
  const out: Dose[][] = grid.slots.map(() => []);
  for (const d of doses) {
    const i = Math.floor((d.t - grid.slots[0]) / grid.colMs);
    if (i >= 0 && i < out.length) out[i].push(d);
  }
  return out;
}

/** The next calculated dose at or after `now` less the grace hour; null when none can be calculated. */
export function nextDue(m: MedOrderRow, now: number, ctx: DoseContext): number | null {
  const f = parseFrequency(m.frequency);
  // Without a repeat only a first dose can be due, which is never more than an hour away.
  const horizon = now + (f.kind === "every" ? f.hours : 1) * HOUR;
  return dosesFor(m, now, horizon, ctx).find((d) => d.state === "due")?.t ?? null;
}

/**
 * How an order stands in a few words: its status while no dose runs, the last dose on file and the next one due. Doses
 * that could not be read may include a later one, so then none is called the last.
 */
export function doseSummary(m: MedOrderRow, now: number, ctx: DoseContext): string {
  const state = orderState(m);
  const given = givenTimes(m, ctx.repeats);
  const last = given[given.length - 1];
  const next = state === "active" || state === "awaiting" ? nextDue(m, now, ctx) : null;
  const word =
    parseFrequency(m.frequency).kind === "continuous" ? "Started" : ctx.repeats ? "Last" : "Given";
  return [
    (state !== "active" || last === undefined) && orderStatusText(m),
    last !== undefined && `${word} ${formatCellTime(last, now)}`,
    next !== null && `Next ${formatCellTime(next, now)}`,
  ]
    .filter(Boolean)
    .join(" · ");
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
