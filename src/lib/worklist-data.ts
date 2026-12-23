/** Reads and writes for the clinical worklists. The rules are in worklists.ts. */
import { supabase } from "@/integrations/supabase/client";
import {
  loadBoardExtras,
  type BoardExtras,
} from "../../supabase/functions/_shared/operations-uses";
import type { VitalsPatient } from "./vitals";
import {
  dischargeBlockers,
  dischargeChecks,
  isAdmitted,
  type CriticalResult,
  type DoseRow,
  type GivenDose,
  type MedOrder,
  type OrderAlert,
  type TaskEvent,
} from "./worklists";

/** The person an action is recorded under. */
export interface Actor {
  name: string;
  role: string;
}

/** Throws on a failed read: a worklist that could not be read must never look like an empty one. */
async function rows<T>(
  what: string,
  read: PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const { data, error } = await read;
  if (error) throw new Error(`${what}: ${error.message}`);
  return (data ?? []) as T[];
}

/* ------------------------------------------- critical results ------------------------------------------- */

export function loadOpenCriticals(where: {
  facility?: string;
  mrn?: string;
}): Promise<CriticalResult[]> {
  return rows<CriticalResult>(
    "Critical results",
    supabase.rpc("open_critical_results", { p_facility: where.facility, p_mrn: where.mrn }),
  );
}

/** Returns the id of the acknowledgement, which is what an undo needs. */
export async function acknowledgeCritical(
  r: CriticalResult,
  actor: Actor,
  readBack: string,
  action: string,
): Promise<string> {
  const { data, error } = await supabase
    .from("critical_result_acks")
    .insert({
      result_kind: r.result_kind,
      result_id: r.result_id,
      mrn: r.mrn,
      facility_name: r.facility_name,
      result_summary: `${r.test_name ?? "Result"}: ${r.result_text ?? ""}`,
      acknowledged_by: actor.name,
      acknowledged_role: actor.role,
      read_back_text: readBack.trim(),
      action_taken: action.trim(),
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

export async function undoAcknowledgement(
  ackId: string,
  r: CriticalResult,
  actor: Actor,
): Promise<void> {
  const { error } = await supabase.from("critical_result_acks").insert({
    action: "retract",
    retracts_id: ackId,
    result_kind: r.result_kind,
    result_id: r.result_id,
    mrn: r.mrn,
    result_summary: "Undo",
    acknowledged_by: actor.name,
    acknowledged_role: actor.role,
  });
  if (error) throw new Error(error.message);
}

export interface AckRecord {
  id: string;
  action: string;
  retracts_id: string | null;
  mrn: string;
  result_summary: string;
  resulted_at: string | null;
  acknowledged_by: string;
  acknowledged_role: string | null;
  acknowledged_at: string;
  read_back_text: string | null;
  action_taken: string | null;
}

/** The latest acknowledgements at a facility that still stand. */
export async function loadRecentAcks(facility: string): Promise<AckRecord[]> {
  const all = await rows<AckRecord>(
    "Acknowledgements",
    supabase
      .from("critical_result_acks")
      .select(
        "id, action, retracts_id, mrn, result_summary, resulted_at, acknowledged_by, acknowledged_role, acknowledged_at, read_back_text, action_taken",
      )
      .eq("facility_name", facility)
      .order("acknowledged_at", { ascending: false })
      .limit(40),
  );
  const undone = new Set(all.map((a) => a.retracts_id).filter(Boolean));
  return all.filter((a) => a.action === "acknowledge" && !undone.has(a.id)).slice(0, 20);
}

/* ------------------------------------------- tasks and discharge ------------------------------------------- */

const EVENT_COLUMNS =
  "id, mrn, category, task_key, event, detail, actor, actor_role, created_at" as const;

export async function recordTask(input: {
  mrn: string;
  facility: string | null;
  category: "nursing" | "discharge";
  key: string;
  label: string;
  event: "done" | "undone";
  detail?: string | null;
  actor: Actor;
}): Promise<void> {
  const { error } = await supabase.from("clinical_task_events").insert({
    mrn: input.mrn,
    facility_name: input.facility,
    category: input.category,
    task_key: input.key,
    label: input.label,
    event: input.event,
    detail: input.detail?.trim() || null,
    actor: input.actor.name,
    actor_role: input.actor.role,
  });
  if (error) throw new Error(error.message);
}

/** Statuses after which a laboratory or imaging order has nothing left to report. */
const FINISHED = /^(reported|resulted|completed|final|cancel|discontinu|rejected)/i;
const stillPending = (r: { status: string | null }) => !FINISHED.test((r.status ?? "").trim());

export interface DischargeState {
  admissionTime: string | null;
  admitted: boolean;
  facility: string | null;
  events: TaskEvent[];
  criticals: CriticalResult[];
  pending: string[];
  appointments: Array<{ id: string; status: string; start_time: string; text: string }>;
}

export async function loadDischargeState(mrn: string): Promise<DischargeState> {
  const [patient, events, criticals, labs, imaging, appointments] = await Promise.all([
    rows<{ admission_time: string | null; status: string | null; facility_name: string | null }>(
      "Patient",
      supabase.from("patients").select("admission_time, status, facility_name").eq("mrn", mrn),
    ),
    rows<TaskEvent>(
      "Discharge checks",
      supabase
        .from("clinical_task_events")
        .select(EVENT_COLUMNS)
        .eq("mrn", mrn)
        .eq("category", "discharge"),
    ),
    loadOpenCriticals({ mrn }),
    rows<{ test_type: string; status: string | null }>(
      "Laboratory orders",
      supabase.from("lab_orders").select("test_type, status").eq("patient_mrn", mrn),
    ),
    rows<{ exam_type: string | null; status: string | null }>(
      "Imaging orders",
      supabase.from("radiology_orders").select("exam_type, status").eq("patient_mrn", mrn),
    ),
    rows<{
      id: string;
      status: string;
      start_time: string;
      service_type: string | null;
      practitioner_name: string | null;
    }>(
      "Appointments",
      supabase
        .from("fhir_appointments")
        .select("id, status, start_time, service_type, practitioner_name")
        .eq("patient_mrn", mrn)
        .in("status", ["proposed", "pending", "booked"])
        .gte("start_time", new Date().toISOString())
        .order("start_time"),
    ),
  ]);
  if (!patient[0]) throw new Error("The patient record was not found");
  return {
    admissionTime: patient[0].admission_time,
    admitted: isAdmitted(patient[0].status),
    facility: patient[0].facility_name,
    events,
    criticals,
    pending: [
      ...labs.filter(stillPending).map((l) => l.test_type),
      ...imaging.filter(stillPending).map((i) => i.exam_type ?? "Imaging"),
    ],
    appointments: appointments.map((a) => ({
      id: a.id,
      status: a.status,
      start_time: a.start_time,
      text: [a.practitioner_name, a.service_type].filter(Boolean).join(", ") || "Appointment",
    })),
  };
}

/**
 * Called at the moment of discharge: reads the checklist again, so a critical result reported while the dialog was
 * open still stops it, then records who asked for the discharge and why. Throws with the reason when it may not go on.
 */
export async function authorizeDischarge(mrn: string, reason: string, actor: Actor): Promise<void> {
  if (!reason.trim()) throw new Error("A reason is required");
  const s = await loadDischargeState(mrn);
  if (!s.admitted) throw new Error("This patient is no longer admitted");
  const blockers = dischargeBlockers(
    dischargeChecks(s.events, mrn, s.admissionTime),
    s.criticals.length,
  );
  if (blockers.length) throw new Error(blockers.join(". "));
  await recordTask({
    mrn,
    facility: s.facility,
    category: "discharge",
    key: "discharge_requested",
    label: "Discharge requested",
    event: "done",
    detail: reason,
    actor,
  });
}

/* ------------------------------------------------- medication ------------------------------------------------- */

/** Records one dose. Throws with the reason when the database refuses it or somebody else got there first. */
export async function giveDose(row: DoseRow, nurse: Actor): Promise<void> {
  if (row.blocked) throw new Error(row.blocked);
  if (row.kind === "repeat") {
    if (row.dueAt === null) throw new Error("This dose has no due time");
    const { error } = await supabase.from("mar_logs").insert({
      medication_order_id: row.orderId,
      due_at: new Date(row.dueAt).toISOString(),
      mrn: row.mrn,
      patient_mrn: row.mrn,
      medication_name: row.medication,
      given_by: nurse.name,
    });
    if (error?.code === "23505") throw new Error("Already recorded by someone else");
    if (error) throw new Error(error.message);
    return;
  }
  // Only while the order still has the status shown. The safety gate may answer with a different status than asked for.
  const { data, error } = await supabase
    .from("medication_orders")
    .update({
      status: "Administered",
      administered_at: new Date().toISOString(),
      administered_by: nurse.name,
    })
    .eq("id", row.orderId)
    .eq("status", row.status)
    .select("status");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("The order changed since this list was read");
  if ((data[0].status ?? "").toUpperCase() !== "ADMINISTERED")
    throw new Error(`Stopped by the safety check (${data[0].status})`);
}

/* ------------------------------------------------- facility data ------------------------------------------------- */

export interface UnitPatient extends VitalsPatient {
  first_name: string | null;
  last_name: string | null;
  room: string | null;
  age: number | null;
  gender: string | null;
  code_status: string | null;
  allergies: string | null;
  environmental_allergies: string | null;
  past_medical_history: string | null;
  assigned_department: string | null;
  admission_time: string | null;
  target_discharge_at: string | null;
  snomed_codes: string[] | null;
}
export interface OpenAlert extends OrderAlert {
  id: string;
  kind: string;
  family: string;
}
export interface UnitData {
  patients: UnitPatient[];
  orders: MedOrder[];
  alerts: OpenAlert[];
  given: GivenDose[];
  events: TaskEvent[];
  labs: Array<{
    id: string;
    patient_mrn: string;
    test_type: string;
    status: string | null;
    created_at: string;
  }>;
  imaging: Array<{ patient_mrn: string; exam_type: string | null; status: string | null }>;
  rapid: Array<{ id: string; mrn: string; trigger_reason: string | null; created_at: string }>;
  charted: Array<{ mrn: string; substance: string; reaction: string | null }>;
  extras: Map<string, BoardExtras>;
}

export const patientName = (p: Pick<UnitPatient, "first_name" | "last_name" | "mrn">) =>
  `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || p.mrn;

/** Everything the medication, task and handoff views need for the patients admitted at one facility. */
export async function loadUnitData(facility: string): Promise<UnitData> {
  const patients = await rows<UnitPatient>(
    "Patients",
    supabase
      .from("patients")
      .select(
        "mrn, first_name, last_name, room, age, gender, code_status, chief_complaint, diagnosis, allergies, environmental_allergies, past_medical_history, assigned_department, admission_time, target_discharge_at, snomed_codes, hr, bp_systolic, bp_diastolic, spo2, rr, temp",
      )
      .eq("facility_name", facility)
      .eq("status", "Admitted")
      .order("room"),
  );
  const mrns = patients.map((p) => p.mrn);
  if (mrns.length === 0)
    return {
      patients,
      orders: [],
      alerts: [],
      given: [],
      events: [],
      labs: [],
      imaging: [],
      rapid: [],
      charted: [],
      extras: new Map(),
    };
  const [orders, alerts, given, events, labs, imaging, rapid, charted, extras] = await Promise.all([
    rows<MedOrder>(
      "Medication orders",
      supabase
        .from("medication_orders")
        .select(
          "id, mrn, patient_mrn, medication_name, drug_name, dose, route, frequency, status, created_at, administered_at",
        )
        .in("patient_mrn", mrns),
    ),
    rows<OpenAlert>(
      "Safety alerts",
      supabase
        .from("clinical_safety_alerts")
        .select("id, mrn, medication_order_id, drug, kind, family, status")
        .in("mrn", mrns)
        .in("status", ["Pending Review", "Rejected"]),
    ),
    rows<GivenDose>(
      "Given doses",
      supabase
        .from("mar_logs")
        .select("medication_order_id, given_at")
        .in("patient_mrn", mrns)
        .not("medication_order_id", "is", null),
    ),
    rows<TaskEvent>(
      "Tasks",
      supabase
        .from("clinical_task_events")
        .select(EVENT_COLUMNS)
        .in("mrn", mrns)
        .eq("category", "nursing"),
    ),
    rows<UnitData["labs"][number]>(
      "Laboratory orders",
      supabase
        .from("lab_orders")
        .select("id, patient_mrn, test_type, status, created_at")
        .in("patient_mrn", mrns),
    ),
    rows<UnitData["imaging"][number]>(
      "Imaging orders",
      supabase
        .from("radiology_orders")
        .select("patient_mrn, exam_type, status")
        .in("patient_mrn", mrns),
    ),
    rows<UnitData["rapid"][number] & { status: string | null }>(
      "Rapid responses",
      supabase
        .from("rapid_response_alerts")
        .select("id, mrn, trigger_reason, created_at, status")
        .in("mrn", mrns)
        .is("resolved_at", null),
    ),
    rows<UnitData["charted"][number]>(
      "Allergies",
      supabase
        .from("allergies")
        .select("mrn, substance, reaction")
        .in("mrn", mrns)
        .eq("status", "active"),
    ),
    loadBoardExtras(supabase, patients),
  ]);
  return {
    patients,
    orders,
    alerts,
    given,
    events,
    labs: labs.filter(stillPending),
    imaging: imaging.filter(stillPending),
    rapid,
    charted,
    extras,
  };
}

/** Orders whose specimen has not been collected yet. */
export const awaitingCollection = (labs: UnitData["labs"]) =>
  labs.filter((l) => /^(ordered|pending collection)$/i.test((l.status ?? "").trim()));
