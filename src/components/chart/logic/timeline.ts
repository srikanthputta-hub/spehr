/** Everything that happened to the patient in one list, newest first. Pure. */
import type {
  AlertRow,
  GivenDoseRow,
  LabRow,
  MedOrderRow,
  NoteRow,
  PatientRecord,
  RadRow,
} from "../types";
import { alertReason, medName, medState, statusText } from "./mar";
import { isCriticalFlag, parseResult, RESULT_FLAG_TEXT } from "./results";

export const EVENT_TYPES = [
  "Admission",
  "Order",
  "Result",
  "Alert",
  "Note",
  "Administration",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface ChartEvent {
  id: string;
  type: EventType;
  at: string | null;
  title: string;
  detail: string;
  critical?: boolean;
}

const join = (...parts: (string | null | undefined)[]) =>
  parts
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(" · ");
const stamp = (e: ChartEvent) => {
  const t = e.at ? Date.parse(e.at) : NaN;
  return Number.isNaN(t) ? null : t;
};
const reported = (s: string | null) => /^(reported|resulted|completed|final)$/i.test(s ?? "");

export function buildTimeline(input: {
  patient: PatientRecord;
  complaint: string;
  /** Every lab order; a value is read only from the released ones. */
  labs: LabRow[];
  meds: MedOrderRow[];
  /** Repeat doses. */
  doses: GivenDoseRow[];
  imaging: RadRow[];
  alerts: AlertRow[];
  notes: NoteRow[];
}): ChartEvent[] {
  const { patient: p } = input;
  const out: ChartEvent[] = [];
  if (p.admission_time)
    out.push({
      id: "admission",
      type: "Admission",
      at: p.admission_time,
      title: "Admitted",
      detail: join(input.complaint, p.assigned_department, p.room),
    });
  if (p.discharge_time)
    out.push({
      id: "discharge",
      type: "Admission",
      at: p.discharge_time,
      title: "Discharged",
      detail: join(p.facility_name),
    });

  for (const l of input.labs) {
    const name = l.test_type ?? "Laboratory test";
    out.push({
      id: `lo-${l.id}`,
      type: "Order",
      at: l.ordered_at ?? l.created_at,
      title: `Laboratory: ${name}`,
      detail: join(l.ordered_by && `Ordered by ${l.ordered_by}`),
    });
    if (!reported(l.status) || !l.result_value) continue;
    const r = parseResult(l.test_type, l.result_value, p.gender);
    out.push({
      id: `lr-${l.id}`,
      type: "Result",
      at: l.created_at,
      title: name,
      detail: join(
        [r.text, r.unit, r.flag && RESULT_FLAG_TEXT[r.flag]].filter(Boolean).join(" "),
        r.ref && `Reference ${r.ref}`,
      ),
      critical: isCriticalFlag(r.flag),
    });
  }

  for (const i of input.imaging) {
    const name = i.exam_type ?? "Imaging";
    out.push({
      id: `io-${i.id}`,
      type: "Order",
      at: i.ordered_at ?? i.created_at,
      title: `Imaging: ${name}`,
      detail: join(i.requested_by && `Requested by ${i.requested_by}`),
    });
    if (!reported(i.status)) continue;
    out.push({
      id: `ir-${i.id}`,
      type: "Result",
      at: i.resulted_at ?? null,
      title: name,
      detail: i.impression ?? "Reported",
      critical: isCriticalImaging(i),
    });
  }

  for (const m of input.meds) {
    const state = medState(m.status);
    const name = medName(m);
    out.push({
      id: `mo-${m.id}`,
      type: "Order",
      at: m.created_at,
      title: state === "home" ? `Home medication recorded: ${name}` : `Medication: ${name}`,
      detail: join(
        m.dose,
        m.route,
        m.frequency,
        state === "held" || state === "rejected" ? statusText(m.status) : null,
        m.ordering_physician,
      ),
    });
    if (state === "active" && m.administered_at)
      out.push({
        id: `ma-${m.id}`,
        type: "Administration",
        at: m.administered_at,
        title: `Given: ${name}`,
        detail: join(m.dose, m.route, m.verified_by && `Verified by ${m.verified_by}`),
      });
    if (m.stopped_at)
      out.push({
        id: `ms-${m.id}`,
        type: "Order",
        at: m.stopped_at,
        title: `Stopped: ${name}`,
        detail: join(m.dose, m.route, m.stopped_by && `Stopped by ${m.stopped_by}`),
      });
  }

  for (const d of input.doses) {
    const m = input.meds.find((x) => x.id === d.medication_order_id);
    if (!m) continue;
    out.push({
      id: `md-${d.id}`,
      type: "Administration",
      at: d.given_at,
      title: `Given: ${medName(m)}`,
      detail: join(m.dose, m.route, d.given_by && `Given by ${d.given_by}`),
    });
  }

  for (const a of input.alerts) {
    const subject = join(a.drug, a.drug_b ?? a.allergy_name).replace(" · ", " and ");
    out.push({
      id: `a-${a.id}`,
      type: "Alert",
      at: a.created_at,
      title: join(`${a.kind} alert`, subject),
      detail: alertReason(a),
      critical: a.status === "Pending Review",
    });
    if (a.decided_at)
      out.push({
        id: `ad-${a.id}`,
        type: "Alert",
        at: a.decided_at,
        title: `Alert ${a.status.toLowerCase()}: ${subject || a.kind}`,
        detail: join(a.decided_by && `Decided by ${a.decided_by}`),
      });
  }

  for (const n of input.notes)
    out.push({
      id: `n-${n.id}`,
      type: "Note",
      at: n.signed_at,
      title: n.note_type ?? "Note",
      detail: join(n.author_name, n.author_role),
    });

  return sortEvents(out);
}

/** Newest first; at the same moment the later step of the pathway comes first; undated events go last. */
export function sortEvents(events: ChartEvent[]): ChartEvent[] {
  const step: Record<EventType, number> = {
    Admission: 0,
    Order: 1,
    Alert: 2,
    Result: 3,
    Administration: 4,
    Note: 5,
  };
  return [...events].sort((a, b) => {
    const x = stamp(a);
    const y = stamp(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return y - x || step[b.type] - step[a.type];
  });
}

/** An empty choice shows everything. */
export const filterEvents = (events: ChartEvent[], types: ReadonlySet<EventType>) =>
  types.size === 0 ? events : events.filter((e) => types.has(e.type));

export const countByType = (events: ChartEvent[]) =>
  Object.fromEntries(
    EVENT_TYPES.map((t) => [t, events.filter((e) => e.type === t).length]),
  ) as Record<EventType, number>;

/** The radiologist's own words: a report that says it is a critical result. "Not critical" and the like do not count. */
export const isCriticalImaging = (i: Pick<RadRow, "impression" | "report_text">) =>
  /\bcritical (result|finding|value)s?\b/i.test(`${i.impression ?? ""} ${i.report_text ?? ""}`) &&
  !/\bno critical (result|finding|value)/i.test(`${i.impression ?? ""} ${i.report_text ?? ""}`);
