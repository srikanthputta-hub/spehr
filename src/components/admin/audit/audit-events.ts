import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";

/** Who acted: a person on a patient, the simulation, or an administrator changing what a role may do. */
export type AuditKind = "clinical" | "simulation" | "access";

export interface AuditEvent {
  key: string;
  time: number;
  kind: AuditKind;
  what: string;
  mrn: string | null;
  who: string;
  facility: string | null;
}

/** The setting that decides whether the simulation acts. It has no time of its own, so it is not an event. */
export interface AutomationState {
  on: boolean;
  by: string | null;
}

export interface AuditRead {
  events: AuditEvent[];
  /** The records that could not be read, in words. */
  failed: string[];
  automation: AutomationState | null;
}

/** Newest rows of each kind of record. A search for one patient reads up to `PATIENT_ROWS` of theirs as well. */
export const LATEST_ROWS = 60;
const PERMISSION_ROWS = 30;
const PATIENT_ROWS = 200;
/** Events listed when the search is not for one patient, whose own events are all listed. */
export const MAX_EVENTS = 150;

type Tables = Database["public"]["Tables"];
type Row<T extends keyof Tables> = Tables[T]["Row"];
type Patient = Pick<
  Row<"patients">,
  | "mrn"
  | "name"
  | "facility_name"
  | "admission_time"
  | "discharge_time"
  | "status"
  | "chief_complaint"
  | "admission_source"
>;
type Lab = Pick<
  Row<"lab_orders">,
  | "id"
  | "patient_mrn"
  | "facility_name"
  | "test_type"
  | "status"
  | "result_value"
  | "ordered_by"
  | "requested_by"
  | "collected_at"
  | "resulted_at"
  | "created_at"
>;
type Med = Pick<
  Row<"medication_orders">,
  | "id"
  | "patient_mrn"
  | "mrn"
  | "facility_name"
  | "drug_name"
  | "drug"
  | "medication_name"
  | "dose"
  | "route"
  | "status"
  | "ordering_physician"
  | "ordered_by"
  | "verified_by"
  | "administered_at"
  | "approved_at"
  | "created_at"
>;
type Imaging = Pick<
  Row<"radiology_orders">,
  | "id"
  | "patient_mrn"
  | "facility_name"
  | "exam_type"
  | "modality"
  | "status"
  | "requested_by"
  | "created_at"
  | "updated_at"
>;
type Allergy = Pick<
  Row<"allergies">,
  "id" | "mrn" | "substance" | "reaction" | "coding_source" | "created_at"
>;
type Permission = Pick<
  Row<"role_permissions">,
  "id" | "facility_name" | "target_role" | "feature_name" | "is_active" | "updated_at" | "author_id"
>;

const NOT_NAMED = "Not recorded";

/** The records name the simulation as their author in several ways. */
const bySimulation = (name: string | null | undefined) =>
  /\b(ghost|system|auto|simulation)/i.test(name ?? "");

/** Who the record names, and so what kind of event it is. A record that names nobody says so. */
const author = (name: string | null | undefined): Pick<AuditEvent, "kind" | "who"> =>
  bySimulation(name)
    ? { kind: "simulation", who: "Simulation" }
    : { kind: "clinical", who: name || NOT_NAMED };

/** "MRN-100002" out of "100002" or "mrn-100002"; null when the search is not for one patient. */
export function searchedMrn(query: string): string | null {
  const m = /^(?:MRN-?)?(\d{4,})$/i.exec(query.trim());
  return m ? `MRN-${m[1]}` : null;
}

const words = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" ");

function patientEvents(p: Patient): AuditEvent[] {
  // Only the simulation stamps where an admission came from; one entered by a person has no source.
  const simulated = ["appointment", "recall", "ghost-triage"].includes(p.admission_source ?? "");
  const base = {
    ...author(simulated ? "simulation" : null),
    mrn: p.mrn,
    facility: p.facility_name,
  };
  const events: AuditEvent[] = [];
  if (p.admission_time)
    events.push({
      ...base,
      key: `adm-${p.mrn}`,
      time: Date.parse(p.admission_time),
      what: `Admitted${p.chief_complaint ? `: ${p.chief_complaint}` : ""}`,
    });
  if (p.discharge_time && /^discharged$/i.test(p.status ?? ""))
    events.push({
      ...base,
      key: `dis-${p.mrn}`,
      time: Date.parse(p.discharge_time),
      what: "Discharged",
    });
  return events;
}

function labEvents(l: Lab): AuditEvent[] {
  const base = { mrn: l.patient_mrn, facility: l.facility_name };
  const test = l.test_type ?? "lab test";
  const events: AuditEvent[] = [];
  if (l.created_at)
    events.push({
      ...base,
      key: `lab-${l.id}-ordered`,
      time: Date.parse(l.created_at),
      ...author(l.ordered_by ?? l.requested_by),
      what: `Lab ordered: ${test}`,
    });
  // The order keeps when it was resulted but not by whom.
  const resulted = l.resulted_at ?? l.collected_at;
  if ((/^resulted$/i.test(l.status ?? "") || l.result_value) && resulted)
    events.push({
      ...base,
      key: `lab-${l.id}-resulted`,
      time: Date.parse(resulted),
      ...author(null),
      // Most results already start with the name of the test.
      what: `Lab resulted: ${l.result_value?.startsWith(test) ? l.result_value : words(test, l.result_value)}`,
    });
  return events;
}

function medEvents(m: Med): AuditEvent[] {
  const drug = words(m.drug_name ?? m.drug ?? m.medication_name ?? "medication", m.dose, m.route);
  const base = { mrn: m.patient_mrn ?? m.mrn, facility: m.facility_name };
  const events: AuditEvent[] = [];
  if (m.created_at)
    events.push({
      ...base,
      key: `med-${m.id}-ordered`,
      time: Date.parse(m.created_at),
      ...author(m.ordering_physician ?? m.ordered_by),
      what: `Medication ordered: ${drug}`,
    });
  if (m.administered_at)
    events.push({
      ...base,
      key: `med-${m.id}-given`,
      time: Date.parse(m.administered_at),
      ...author(null),
      what: `Medication given: ${drug}`,
    });
  // An order can be verified without a time; it is then listed at the time it was written, as the closest one known.
  const verified = m.approved_at ?? (/^approved$/i.test(m.status ?? "") ? m.created_at : null);
  if (verified && !m.administered_at)
    events.push({
      ...base,
      key: `med-${m.id}-verified`,
      time: Date.parse(verified),
      ...author(m.verified_by),
      what: `Medication verified: ${drug}`,
    });
  return events;
}

function imagingEvents(r: Imaging): AuditEvent[] {
  const base = { mrn: r.patient_mrn, facility: r.facility_name };
  const exam = r.exam_type ?? r.modality ?? "study";
  const events: AuditEvent[] = [];
  if (r.created_at)
    events.push({
      ...base,
      key: `img-${r.id}-ordered`,
      time: Date.parse(r.created_at),
      ...author(r.requested_by),
      what: `Imaging ordered: ${exam}`,
    });
  if (/^reported$/i.test(r.status ?? "") && r.updated_at)
    events.push({
      ...base,
      key: `img-${r.id}-reported`,
      time: Date.parse(r.updated_at),
      ...author(null),
      what: `Imaging reported: ${exam}`,
    });
  return events;
}

function allergyEvents(a: Allergy): AuditEvent[] {
  if (!a.created_at || !a.substance) return [];
  return [
    {
      key: `allergy-${a.id}`,
      time: Date.parse(a.created_at),
      // The source is who coded the substance; "nlp-…" is the text reader of the simulation.
      ...author(a.coding_source?.startsWith("nlp-") ? "simulation" : null),
      mrn: a.mrn,
      facility: null,
      what: `Allergy recorded: ${a.substance}${a.reaction ? `, reaction ${a.reaction}` : ""}`,
    },
  ];
}

function permissionEvents(r: Permission): AuditEvent[] {
  if (!r.updated_at) return [];
  return [
    {
      key: `perm-${r.id}`,
      time: Date.parse(r.updated_at),
      kind: "access",
      who: r.author_id ?? NOT_NAMED,
      mrn: null,
      facility: r.facility_name,
      what: `${r.is_active ? "Allowed" : "Switched off"} for ${r.target_role}: ${r.feature_name}`,
    },
  ];
}

const SELECT = {
  patients:
    "mrn, name, facility_name, admission_time, discharge_time, status, chief_complaint, admission_source",
  labs: "id, patient_mrn, facility_name, test_type, status, result_value, ordered_by, requested_by, collected_at, resulted_at, created_at",
  meds: "id, patient_mrn, mrn, facility_name, drug_name, drug, medication_name, dose, route, status, ordering_physician, ordered_by, verified_by, administered_at, approved_at, created_at",
  imaging:
    "id, patient_mrn, facility_name, exam_type, modality, status, requested_by, created_at, updated_at",
  allergies: "id, mrn, substance, reaction, coding_source, created_at",
} as const;

type Answer = { data: unknown; error: { message: string } | null };
type Read = { name: string; to: (row: never) => AuditEvent[]; ask: () => PromiseLike<Answer> };

/** What is read: the latest of everything, and all of one patient's records when `mrn` is given. */
function reads(mrn: string | null): Read[] {
  const newest = { ascending: false };
  const list = (all: boolean): Read[] => [
    {
      name: "admissions",
      to: patientEvents,
      ask: () => {
        const q = supabase.from("patients").select(SELECT.patients);
        return all
          ? q.order("admission_time", newest).limit(LATEST_ROWS)
          : q.eq("mrn", mrn!).limit(5);
      },
    },
    {
      name: "lab orders",
      to: labEvents,
      ask: () => {
        const q = supabase.from("lab_orders").select(SELECT.labs).order("created_at", newest);
        return all ? q.limit(LATEST_ROWS) : q.eq("patient_mrn", mrn!).limit(PATIENT_ROWS);
      },
    },
    {
      name: "medication orders",
      to: medEvents,
      ask: () => {
        const q = supabase
          .from("medication_orders")
          .select(SELECT.meds)
          .order("created_at", newest);
        return all ? q.limit(LATEST_ROWS) : q.eq("patient_mrn", mrn!).limit(PATIENT_ROWS);
      },
    },
    {
      name: "imaging orders",
      to: imagingEvents,
      ask: () => {
        const q = supabase
          .from("radiology_orders")
          .select(SELECT.imaging)
          .order("created_at", newest);
        return all ? q.limit(LATEST_ROWS) : q.eq("patient_mrn", mrn!).limit(PATIENT_ROWS);
      },
    },
    {
      name: "allergies",
      to: allergyEvents,
      ask: () => {
        const q = supabase.from("allergies").select(SELECT.allergies).order("created_at", newest);
        return all ? q.limit(LATEST_ROWS) : q.eq("mrn", mrn!).limit(PATIENT_ROWS);
      },
    },
  ];
  return [
    ...list(true),
    ...(mrn ? list(false) : []),
    {
      name: "permission changes",
      to: permissionEvents,
      ask: () =>
        supabase
          .from("role_permissions")
          .select("id, facility_name, target_role, feature_name, is_active, updated_at, author_id")
          .order("updated_at", newest)
          .limit(PERMISSION_ROWS),
    },
  ];
}

const inTime = (ask: () => PromiseLike<Answer>) =>
  fetchWithTimeout<Answer>(async () => await ask(), { data: null, error: DATABASE_TIMEOUT });

/**
 * The log, newest first, put together from the records themselves: the database keeps no separate log of actions, so
 * an event is as complete as the record it comes from.
 */
export async function readAuditLog(mrn: string | null): Promise<AuditRead> {
  const list = reads(mrn);
  const [settings, ...answers] = await Promise.all([
    inTime(() =>
      supabase
        .from("system_settings")
        .select("automation_enabled, author_id")
        .eq("id", 1)
        .maybeSingle(),
    ),
    ...list.map((r) => inTime(r.ask)),
  ]);
  const byKey = new Map<string, AuditEvent>();
  const failed = new Set<string>();
  answers.forEach(({ data, error }, i) => {
    if (error) failed.add(list[i].name);
    for (const row of (data ?? []) as never[])
      for (const e of list[i].to(row)) if (!byKey.has(e.key)) byKey.set(e.key, e);
  });
  const all = [...byKey.values()].sort((a, b) => b.time - a.time);
  // One patient's own events must not be pushed out by newer ones of everybody else.
  const events = mrn ? all.filter((e) => e.mrn === mrn) : all.slice(0, MAX_EVENTS);
  const s = settings.data as {
    automation_enabled: boolean | null;
    author_id: string | null;
  } | null;
  return {
    events,
    failed: [...failed],
    automation:
      typeof s?.automation_enabled === "boolean"
        ? { on: s.automation_enabled, by: s.author_id }
        : null,
  };
}
