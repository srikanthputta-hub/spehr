// Outbound FHIR poll — server-side, browser-independent push of
// clinical + billing/appointment resources to Medblocks.
//
// Runs on a pg_cron schedule (every ~30-45s). Reads the three durable
// cursors from `public.fhir_sync_state`:
//    outbound_invoice_last_synced_at
//    outbound_chargeitem_last_synced_at
//    outbound_appointment_last_synced_at
//    outbound_clinical_last_synced_at   <-- covers meds / labs / notes /
//                                            conditions / patient demographics
//                                            on a single per-MRN cursor
// Queries each source table for rows changed since that cursor, builds
// FHIR R4 resources with STABLE ids and the `urn:spehr:source|spehr` tag,
// and POSTs them as a `type=transaction` bundle of PUT entries to the
// upstream FHIR server (idempotent — safe to co-exist with the
// client-side `useBackgroundFhirSync` fast-path).
//
// Notes on scoping:
//  • fhir_charge_items has no `updated_at` — we use `created_at`.
//  • fhir_appointments selection is driven by the `needs_fhir_push` dirty
//    flag (set by a DB trigger on status/time/facility/practitioner change,
//    cleared only by an explicit ack after a confirmed push here) — NOT by
//    a null `fhir_id`. Every appointment row, reception- or
//    myspehr-originated, carries a stable `fhir_id` from insert onward
//    (backfilled `appt-<uuid>` for pre-existing rows), and every writer PUTs
//    to that SAME id, so a myspehr-originated row's local status changes
//    now round-trip back out instead of being silently dropped.
//  • Clinical push does NOT gate on discharge status. Matches the client
//    hook (`useBackgroundFhirSync` line 385-390: "Full live sync mode:
//    every patient is eligible regardless of admission status.").

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { conditionCategoryFor } from "../_shared/fhir-condition-category.ts";
import { diffEntries, labFlagAndRange, withLabResult } from "../_shared/fhir-push-diff.ts";
import {
  cancelledLast,
  labObservationStatus,
  medicationRequestStatus,
  serviceRequestStatus,
} from "../_shared/order-fhir-status.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const FHIR_SERVER_URL = (Deno.env.get("FHIR_SERVER_URL") ?? "").replace(/\/+$/, "");
const FHIR_BEARER_TOKEN = Deno.env.get("FHIR_BEARER_TOKEN") ?? "";
const FHIR_APIKEY = Deno.env.get("FHIR_APIKEY") ?? "";

const BATCH_LIMIT = 200;
// Distinct MRNs handled per clinical poll cycle. A single MRN with a
// full slate of meds/labs/notes/conditions produces ~20-40 FHIR entries;
// 25 MRNs per cycle × ~30 entries ≈ well under Medblocks' bundle limits.
const CLINICAL_MRN_LIMIT = 25;
// Per-bundle upstream timeout for the FHIR transaction POST.
const FHIR_PUSH_TIMEOUT_MS = 20_000;

function isoMax(a: string, b: string): string {
  const ai = toIso(a),
    bi = toIso(b);
  return new Date(ai).getTime() >= new Date(bi).getTime() ? ai : bi;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "content-type": "application/json" },
  });
}

function fhirHeaders(): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Type": "application/fhir+json",
    Accept: "application/fhir+json",
    Authorization: `Bearer ${FHIR_BEARER_TOKEN}`,
  };
  if (FHIR_APIKEY) h.Apikey = FHIR_APIKEY;
  return h;
}

function toIso(ts: string | null | undefined): string {
  if (!ts) return new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const d = new Date(ts.includes("T") ? ts : ts.replace(" ", "T"));
  if (isNaN(d.getTime())) return new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  return d.toISOString();
}

async function readState(admin: any, key: string): Promise<string> {
  const { data } = await admin.from("fhir_sync_state").select("value").eq("key", key).maybeSingle();
  // Preserve raw postgres text (with microsecond precision) so `.gt()`
  // doesn't re-match the same row after we already pushed it. Fall back to
  // a 24h window if the cursor row is missing.
  const ts = data?.value?.ts;
  if (typeof ts === "string" && ts.length) return ts;
  return new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
}

async function writeState(admin: any, key: string, ts: string) {
  await admin.from("fhir_sync_state").upsert({ key, value: { ts } }, { onConflict: "key" });
}

// Composite cursor for the clinical poll. See `pollClinical` for the
// full rationale — short version: a scalar `{ ts }` cursor cannot make
// forward progress when more than CLINICAL_MRN_LIMIT MRNs share the
// exact same `updated_at` (routine after bulk auto-admits). We store
// the last-processed MRN alongside the ts and use lexicographic
// `(ts, mrn)` ordering so the batch boundary can fall inside a tied ts
// bucket without starving the tail.
type ClinicalCursor = { ts: string; mrn: string };

async function readClinicalCursor(admin: any): Promise<ClinicalCursor> {
  const { data } = await admin
    .from("fhir_sync_state")
    .select("value")
    .eq("key", "outbound_clinical_last_synced_at")
    .maybeSingle();
  const v = data?.value ?? {};
  const ts =
    typeof v.ts === "string" && v.ts.length
      ? v.ts
      : new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const mrn = typeof v.mrn === "string" ? v.mrn : "";
  return { ts, mrn };
}

async function writeClinicalCursor(admin: any, cursor: ClinicalCursor) {
  await admin
    .from("fhir_sync_state")
    .upsert(
      { key: "outbound_clinical_last_synced_at", value: { ts: cursor.ts, mrn: cursor.mrn } },
      { onConflict: "key" },
    );
}

// Per-MRN consecutive-failure counter. Persisted in fhir_sync_state under
// the single key `clinical_failcounts` as `{ counts: { [mrn]: n } }` so we
// can force-advance the cursor past an MRN that repeatedly fails (previously
// a single unbuildable MRN — e.g. deleted/orphaned patient — would set
// hardStop=true forever and freeze ALL downstream clinical sync).
const FAILCOUNT_KEY = "clinical_failcounts";
const FAILCOUNT_THRESHOLD = 3;

async function readFailCounts(admin: any): Promise<Record<string, number>> {
  const { data } = await admin
    .from("fhir_sync_state")
    .select("value")
    .eq("key", FAILCOUNT_KEY)
    .maybeSingle();
  const c = (data?.value?.counts ?? {}) as Record<string, number>;
  return typeof c === "object" && c ? c : {};
}

async function writeFailCounts(admin: any, counts: Record<string, number>) {
  await admin
    .from("fhir_sync_state")
    .upsert({ key: FAILCOUNT_KEY, value: { counts } }, { onConflict: "key" });
}

// Strict lexicographic > on (ts, mrn) pairs. Ties on ts are broken by mrn.
function cursorGt(a: { ts: string; mrn: string }, b: { ts: string; mrn: string }): boolean {
  if (a.ts !== b.ts) return a.ts > b.ts;
  return a.mrn > b.mrn;
}

/* ---------------- Builders (server-side copies of src/lib/fhir-bundle.ts) --- */

const SPEHR_TAG = { system: "urn:spehr:source", code: "spehr" };

function fhirSafeId(input: string): string {
  return (
    String(input ?? "")
      .replace(/[^A-Za-z0-9\-\.]/g, "-")
      .slice(0, 64) || "unknown"
  );
}

function tagged<T extends Record<string, any>>(r: T): T {
  return { ...r, meta: { ...(r.meta ?? {}), tag: [{ ...SPEHR_TAG }] } };
}

function buildInvoice(row: any) {
  const status = String(row.status ?? "").toLowerCase() === "balanced" ? "balanced" : "issued";
  const currency = row.currency ?? "USD";
  const subtotal = Number(row.subtotal ?? 0);
  const total = Number(row.total ?? subtotal);
  const paymentOrigin: string | null = row.payment_origin ?? null;
  const paymentTerms =
    status === "balanced" && row.paid_at
      ? paymentOrigin === "auto-pay-timeout"
        ? `Auto-paid ${row.paid_at} (no portal payment within timeout of discharge)`
        : `Paid ${row.paid_at}`
      : undefined;
  return tagged({
    resourceType: "Invoice",
    id: fhirSafeId(row.invoice_no),
    identifier: [
      { system: "urn:spehr:invoice-no", value: row.invoice_no },
      { system: "urn:spehr:invoice-uuid", value: row.id },
    ],
    status,
    subject: { reference: `Patient/${row.mrn}` },
    recipient: { reference: `Patient/${row.mrn}` },
    date: row.issued_at ?? undefined,
    issuer: row.facility_name ? { display: row.facility_name } : undefined,
    totalNet: { value: subtotal, currency },
    totalGross: { value: total, currency },
    paymentTerms,
    ...(paymentOrigin
      ? { extension: [{ url: "urn:spehr:payment-origin", valueCode: paymentOrigin }] }
      : {}),
  });
}

function buildChargeItem(row: any, invoiceNo?: string | null) {
  const currency = row.currency ?? "USD";
  const quantity = Number(row.quantity ?? 1);
  const unitPrice = Number(row.unit_price ?? 0);
  const amount = Number(row.amount ?? unitPrice * quantity);
  const codeSystem =
    row.code_system && row.code_system !== "internal" ? row.code_system : "urn:spehr:charge-code";
  return tagged({
    resourceType: "ChargeItem",
    id: fhirSafeId(`charge-${row.id}`),
    identifier: [{ system: "urn:spehr:charge-uuid", value: row.id }],
    status: "billable",
    code: {
      coding: [{ system: codeSystem, code: row.charge_code, display: row.description }],
      text: row.description,
    },
    subject: { reference: `Patient/${row.mrn}` },
    // FHIR R4: ChargeItem.context is Encounter|EpisodeOfCare only.
    // Link back to the Invoice via supportingInformation instead.
    supportingInformation: invoiceNo
      ? [{ reference: `Invoice/${fhirSafeId(invoiceNo)}` }]
      : undefined,
    occurrenceDateTime: row.service_date ?? undefined,
    quantity: { value: quantity },
    priceOverride: { value: unitPrice, currency },
    totalPriceComponent: { type: "base", amount: { value: amount, currency } },
    extension: [
      { url: "urn:spehr:charge-category", valueString: row.category ?? "uncategorized" },
      ...(row.invoice_id ? [{ url: "urn:spehr:invoice-uuid", valueString: row.invoice_id }] : []),
    ],
  });
}

// v2-0276 appointment-type code used for recall-originated appointments
// (rows inserted by the discharge-recall feature, `origin = 'recall'`).
const V2_0276 = "http://terminology.hl7.org/CodeSystem/v2-0276";

function buildAppointment(row: any) {
  const status = String(row.status ?? "booked").toLowerCase();
  const origin = row.origin ?? "reception";
  const participants: any[] = [];
  if (row.patient_mrn) {
    participants.push({
      actor: {
        reference: `Patient/${fhirSafeId(row.patient_mrn)}`,
        display: row.patient_name ?? undefined,
      },
      status: "accepted",
    });
  }
  if (row.practitioner_name) {
    participants.push({ actor: { display: row.practitioner_name }, status: "accepted" });
  }

  // Body-level extension marking spehr as the last writer of this
  // resource version, independent of `meta.tag` (which HAPI may or may not
  // carry forward across versions — see fhir-ingest.ts's self-echo check).
  const extension: any[] = [{ url: "urn:spehr:last-writer", valueCode: "spehr" }];
  // The Composition this appointment was recalled from, if any. Kept as a
  // soft string extension rather than a hard FHIR `supportingInformation`
  // Reference — HAPI's referential-integrity check would reject the whole
  // transaction bundle if that Composition doesn't exist yet on the server.
  if (row.source_composition_id) {
    extension.push({
      url: "urn:spehr:source-composition-id",
      valueString: String(row.source_composition_id),
    });
  }

  // Stable id: every writer (reception insert trigger, outbound poller,
  // client-side background sync) keys off `fhir_id`, so there is exactly
  // one FHIR Appointment resource per row regardless of who wrote it last.
  const id = fhirSafeId(row.fhir_id ?? `appt-${row.id}`);

  return {
    resourceType: "Appointment",
    id,
    identifier: [{ system: "urn:spehr:appointment-uuid", value: row.id }],
    status,
    description: row.description ?? row.service_type ?? undefined,
    comment: row.comment ?? undefined,
    start: row.start_time,
    end: row.end_time,
    serviceType: row.service_type ? [{ text: row.service_type }] : undefined,
    ...(origin === "recall"
      ? {
          appointmentType: {
            coding: [
              {
                system: V2_0276,
                code: "FOLLOWUP",
                display: "A follow up visit from a previous appointment",
              },
            ],
          },
        }
      : {}),
    participant:
      participants.length > 0
        ? participants
        : [{ status: "needs-action", actor: { display: "Unknown" } }],
    ...(row.facility_name ? { location: [{ display: row.facility_name }] } : {}),
    extension,
    meta: {
      tag: [{ ...SPEHR_TAG }, { system: "urn:spehr:appointment-origin", code: String(origin) }],
    },
  };
}

/* ---------------- Clinical builders (mirror src/lib/fhir-bundle.ts) ------ */
//
// Every stable ID below matches the client-side `stableIds` map so both
// paths PUT the SAME resource id and re-applications are idempotent.
// Reference: src/lib/fhir-bundle.ts lines 248-291.

function slugify(input: string): string {
  return (
    String(input ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "unknown"
  );
}

const LAB_LOINC_BY_NAME: Record<string, string> = {
  hemoglobin: "718-7",
  hgb: "718-7",
  wbc: "6690-2",
  "white blood cell count": "6690-2",
  glucose: "2345-7",
  creatinine: "2160-0",
  // Verified against loinc.org: 89579-7 is Troponin I (high sensitivity), NOT
  // troponin T. Mirrors LAB_LOINC_BY_NAME in src/lib/fhir-bundle.ts.
  "troponin i hs": "89579-7",
  "high sensitivity troponin i": "89579-7",
  "troponin t hs": "67151-1",
  "high sensitivity troponin t": "67151-1",
  "troponin i": "10839-9",
  "troponin t": "6598-7",
  "creatine kinase": "2157-6",
  ck: "2157-6",
  platelets: "777-3",
  hematocrit: "4544-3",
  sodium: "2951-2",
  potassium: "2823-3",
};
function loincForLabName(name: string | null | undefined): string | null {
  if (!name) return null;
  const n = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (LAB_LOINC_BY_NAME[n]) return LAB_LOINC_BY_NAME[n];
  for (const k of Object.keys(LAB_LOINC_BY_NAME)) if (n.includes(k)) return LAB_LOINC_BY_NAME[k];
  return null;
}

const stableIds = {
  patient: (mrn: string) => mrn,
  encounter: (mrn: string) => `enc-${mrn}`,
  medRequest: (drug: string, mrn: string) => `medreq-${slugify(drug)}-${mrn}`,
  medAdmin: (drug: string, mrn: string) => `medadmin-${slugify(drug)}-${mrn}`,
  lab: (name: string, mrn: string, loinc?: string | null) => {
    if (loinc) {
      const code = String(loinc)
        .replace(/[^A-Za-z0-9\-\.]/g, "")
        .slice(0, 40);
      if (code) return `lab-${code}-${mrn}`;
    }
    return `lab-${slugify(name)}-${mrn}`;
  },
  condition: (type: string, mrn: string) =>
    `cond-${slugify(type).slice(0, 30) || "unknown"}-${mrn}`,
  docRef: (mrn: string) => `docref-${mrn}`,
  allergy: (substance: string, mrn: string) => `allergy-${slugify(substance)}-${mrn}`,
};

const noteStableIds = {
  providerNote: (id: string) => `docref-provider-note-${id}`,
  shiftNote: (id: string) => `docref-shift-note-${id}`,
};

function radStableId(r: any, mrn: string): string {
  // Keyed by the ORDER's own row id, not exam type / SNOMED code — a
  // patient can have multiple distinct orders for the same study, and
  // keying on snomed_code/exam_type alone made every same-type study
  // collide onto one FHIR id (the second order's PUT silently clobbered
  // the first order's ServiceRequest on the Medblocks server).
  const seed = r.id
    ? String(r.id)
        .replace(/[^A-Za-z0-9\-\.]/g, "")
        .slice(0, 40)
    : r.snomed_code
      ? String(r.snomed_code)
          .replace(/[^A-Za-z0-9\-\.]/g, "")
          .slice(0, 20)
      : slugify(r.exam_type ?? "exam");
  return `svcreq-rad-${seed || "exam"}-${mrn}`;
}

function buildPatientResource(p: any) {
  const name = p.name ?? [p.first_name, p.last_name].filter(Boolean).join(" ");
  const [given, ...rest] = String(name ?? "").split(" ");
  const family = rest.join(" ") || given || "";
  const g = String(p.gender ?? p.biological_sex ?? "").toLowerCase();
  return tagged({
    resourceType: "Patient",
    id: stableIds.patient(p.mrn),
    identifier: [{ system: "urn:spehr:mrn", value: p.mrn }],
    name: name ? [{ use: "official", given: given ? [given] : [], family }] : undefined,
    gender: g.startsWith("m") ? "male" : g.startsWith("f") ? "female" : "unknown",
    birthDate: p.dob ?? undefined,
    telecom: p.phone ? [{ system: "phone", value: p.phone }] : undefined,
    address: p.address ? [{ text: p.address }] : undefined,
    managingOrganization: p.facility_name ? { display: p.facility_name } : undefined,
  });
}

function buildEncounterResource(p: any) {
  const status =
    String(p.status ?? "").toLowerCase() === "discharged" || p.discharge_time
      ? "finished"
      : "in-progress";
  return tagged({
    resourceType: "Encounter",
    id: stableIds.encounter(p.mrn),
    identifier: [{ system: "urn:spehr:encounter", value: stableIds.encounter(p.mrn) }],
    status,
    // spehr's admissions are inpatient ward stays (Cardiology, Neurology,
    // etc. -- there is no "Emergency Department" in this hospital's
    // assigned_department values), so IMP is the correct class. EMER was
    // hardcoded here regardless of actual department.
    class: {
      system: "http://terminology.hl7.org/CodeSystem/v3-ActCode",
      code: "IMP",
      display: "inpatient encounter",
    },
    subject: { reference: `Patient/${p.mrn}` },
    period: { start: p.admission_time ?? undefined, end: p.discharge_time ?? undefined },
    reasonCode: p.chief_complaint ? [{ text: p.chief_complaint }] : undefined,
    serviceProvider: p.facility_name ? { display: p.facility_name } : undefined,
    location: p.room
      ? [
          {
            location: {
              display: p.assigned_department ? `${p.room} (${p.assigned_department})` : p.room,
            },
          },
        ]
      : undefined,
    participant: p.primary_care_physician
      ? [
          {
            type: [
              {
                coding: [
                  {
                    system: "http://terminology.hl7.org/CodeSystem/v3-ParticipationType",
                    code: "ATND",
                    display: "attender",
                  },
                ],
              },
            ],
            individual: { display: p.primary_care_physician },
          },
        ]
      : undefined,
  });
}

function buildMedRequest(mrn: string, m: any) {
  const drug = m.drug_name ?? m.medication_name ?? m.drug ?? "medication";
  const raw = String(m.status ?? "").toLowerCase();
  const status = medicationRequestStatus(m.status);
  const medCC = m.rxnorm_code
    ? {
        coding: [
          {
            system: "http://www.nlm.nih.gov/research/umls/rxnorm",
            code: m.rxnorm_code,
            display: m.rxnorm_display ?? drug,
          },
        ],
        text: `${drug}${m.dose ? ` ${m.dose}` : ""}`,
      }
    : { text: `${drug}${m.dose ? ` ${m.dose}` : ""}` };
  return tagged({
    resourceType: "MedicationRequest",
    id: stableIds.medRequest(`${drug}${m.dose ? `-${m.dose}` : ""}`, mrn),
    status,
    ...(raw.includes("rejected")
      ? { statusReason: { text: "Rejected — safety/allergy conflict" } }
      : {}),
    intent: "order",
    medicationCodeableConcept: medCC,
    subject: { reference: `Patient/${mrn}` },
    encounter: { reference: `Encounter/${stableIds.encounter(mrn)}` },
    authoredOn: m.created_at ?? undefined,
    requester:
      m.ordered_by || m.ordering_physician
        ? { display: m.ordering_physician ?? m.ordered_by }
        : undefined,
    dosageInstruction: m.route
      ? [{ route: { text: m.route }, text: `${m.dose ?? ""} ${m.route}`.trim() }]
      : undefined,
  });
}

function buildMedAdmin(mrn: string, m: any) {
  const drug = m.drug_name ?? m.medication_name ?? m.drug ?? "medication";
  const medCC = m.rxnorm_code
    ? {
        coding: [
          {
            system: "http://www.nlm.nih.gov/research/umls/rxnorm",
            code: m.rxnorm_code,
            display: m.rxnorm_display ?? drug,
          },
        ],
        text: `${drug}${m.dose ? ` ${m.dose}` : ""}`,
      }
    : { text: `${drug}${m.dose ? ` ${m.dose}` : ""}` };
  return tagged({
    resourceType: "MedicationAdministration",
    id: stableIds.medAdmin(`${drug}${m.dose ? `-${m.dose}` : ""}`, mrn),
    status: "completed",
    medicationCodeableConcept: medCC,
    subject: { reference: `Patient/${mrn}` },
    context: { reference: `Encounter/${stableIds.encounter(mrn)}` },
    effectiveDateTime: m.administered_at ?? m.updated_at ?? m.created_at ?? undefined,
    performer:
      m.ordering_physician || m.ordered_by
        ? [{ actor: { display: m.ordering_physician ?? m.ordered_by } }]
        : undefined,
  });
}

function buildLabObservation(mrn: string, l: any) {
  const loinc = l.loinc_code ?? loincForLabName(l.test_type ?? l.test_name);
  const id = stableIds.lab(l.test_type ?? l.test_name ?? l.id ?? "unknown", mrn, loinc);
  const value = l.result_value ?? "";
  const numeric = value ? Number((String(value).match(/-?\d+(\.\d+)?/) ?? [])[0]) : NaN;
  return tagged({
    resourceType: "Observation",
    id,
    status: labObservationStatus(l.status, !!value),
    category: [
      {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/observation-category",
            code: "laboratory",
            display: "Laboratory",
          },
        ],
      },
    ],
    code: loinc
      ? {
          coding: [
            {
              system: "http://loinc.org",
              code: loinc,
              display: l.test_type ?? l.test_name ?? undefined,
            },
          ],
          text: l.test_type ?? l.test_name ?? "Lab",
        }
      : { text: l.test_type ?? l.test_name ?? "Lab" },
    subject: { reference: `Patient/${mrn}` },
    encounter: { reference: `Encounter/${stableIds.encounter(mrn)}` },
    effectiveDateTime: l.collected_at ?? l.created_at ?? undefined,
    ...(Number.isFinite(numeric)
      ? { valueQuantity: { value: numeric, unit: l.unit ?? undefined } }
      : value
        ? { valueString: String(value) }
        : {}),
    ...(value ? labFlagAndRange(l) : {}),
  });
}

// ServiceRequest for the placer→filler pattern. Emitted for every lab order,
// regardless of whether a result is already present. Cross-account Labs
// accounts key their result Observations to this ServiceRequest via
// `basedOn`, so the id MUST be stable (see stableIds.lab) and identical to
// the Observation id family the filler references. `status` flips to
// "completed" once a result_value exists locally so cross-account listeners
// can distinguish outstanding vs. fulfilled orders.
function buildLabServiceRequest(mrn: string, l: any) {
  const loinc = l.loinc_code ?? loincForLabName(l.test_type ?? l.test_name);
  const baseId = stableIds.lab(l.test_type ?? l.test_name ?? l.id ?? "unknown", mrn, loinc);
  const id = `svcreq-${baseId.replace(/^lab-/, "")}`;
  const requester = l.requested_by || l.ordered_by;
  return tagged({
    resourceType: "ServiceRequest",
    id,
    status: serviceRequestStatus(l.status, !!l.result_value),
    intent: "order",
    category: [
      {
        coding: [
          { system: "http://snomed.info/sct", code: "108252007", display: "Laboratory procedure" },
        ],
      },
    ],
    code: loinc
      ? {
          coding: [
            {
              system: "http://loinc.org",
              code: loinc,
              display: l.test_type ?? l.test_name ?? undefined,
            },
          ],
          text: l.test_type ?? l.test_name ?? "Lab",
        }
      : { text: l.test_type ?? l.test_name ?? "Lab" },
    subject: { reference: `Patient/${mrn}` },
    encounter: { reference: `Encounter/${stableIds.encounter(mrn)}` },
    authoredOn: l.created_at ?? undefined,
    ...(requester ? { requester: { display: requester } } : {}),
  });
}

// ServiceRequest for radiology (placer → filler pattern, imaging category).
// The partner Radiology/Imaging account keys its DiagnosticReport back to
// this ServiceRequest via `basedOn`, so the id MUST be stable across ticks.
function buildRadiologyServiceRequest(mrn: string, r: any) {
  const id = radStableId(r, mrn);
  const requester = r.requested_by;
  const hasReport = !!(r.report_text || r.impression);
  return tagged({
    resourceType: "ServiceRequest",
    id,
    status: serviceRequestStatus(r.status, hasReport),
    intent: "order",
    category: [
      {
        coding: [{ system: "http://snomed.info/sct", code: "363679005", display: "Imaging" }],
      },
    ],
    code: r.snomed_code
      ? {
          coding: [
            {
              system: "http://snomed.info/sct",
              code: r.snomed_code,
              display: r.snomed_display ?? r.exam_type ?? undefined,
            },
          ],
          text: r.exam_type ?? r.snomed_display ?? "Imaging exam",
        }
      : { text: r.exam_type ?? "Imaging exam" },
    subject: { reference: `Patient/${mrn}` },
    encounter: { reference: `Encounter/${stableIds.encounter(mrn)}` },
    authoredOn: r.ordered_at ?? r.created_at ?? undefined,
    ...(r.body_part ? { bodySite: [{ text: r.body_part }] } : {}),
    ...(r.clinical_indication ? { reasonCode: [{ text: r.clinical_indication }] } : {}),
    ...(requester ? { requester: { display: requester } } : {}),
  });
}

function buildCondition(
  mrn: string,
  c: any,
  opts: { type: string; verification: "provisional" | "confirmed"; recordedDate?: string | null },
) {
  const coding: any[] = [];
  if (c.snomed_code)
    coding.push({
      system: "http://snomed.info/sct",
      code: c.snomed_code,
      display: c.snomed_display ?? c.display_text ?? undefined,
    });
  if (c.icd10_code)
    coding.push({
      system: "http://hl7.org/fhir/sid/icd-10-cm",
      code: c.icd10_code,
      display: c.icd10_display ?? c.display_text ?? undefined,
    });
  const text = c.display_text ?? c.snomed_display ?? c.icd10_display ?? opts.type;
  return tagged({
    resourceType: "Condition",
    id: stableIds.condition(opts.type, mrn),
    clinicalStatus: {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/condition-clinical",
          code: c.clinical_status ?? "active",
        },
      ],
    },
    verificationStatus: {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
          code: c.verification_status ?? opts.verification,
        },
      ],
    },
    // from conditions.category (problem-list-item / medical-history -> Problem List Item); no category (the
    // chief-complaint Condition) stays an encounter diagnosis
    category: conditionCategoryFor(c.category),
    code: coding.length > 0 ? { coding, text } : { text },
    subject: { reference: `Patient/${mrn}` },
    encounter: { reference: `Encounter/${stableIds.encounter(mrn)}` },
    recordedDate: opts.recordedDate ?? c.coded_at ?? c.created_at ?? undefined,
  });
}

// AllergyIntolerance — one per `allergies` row, with its linked
// `allergy_reactions` rows (if any) as `reaction[].manifestation`. This
// server-side poll previously never built this resource type at all, so a
// documented allergy only round-tripped to Medblocks if the client-side
// `useBackgroundFhirSync` hook happened to be running in an open browser
// tab — the same "open-tab-only" reliability gap already fixed for other
// resource types in this pipeline.
function buildAllergyIntolerance(mrn: string, a: any, reactions: any[]) {
  const reactionEntries = reactions
    .filter((rx) => !!rx?.manifestation)
    .map((rx) => ({
      manifestation: [
        rx.snomed_code
          ? {
              coding: [
                {
                  system: "http://snomed.info/sct",
                  code: rx.snomed_code,
                  display: rx.snomed_display ?? rx.manifestation,
                },
              ],
              text: rx.manifestation,
            }
          : { text: rx.manifestation },
      ],
      severity:
        String(a.severity ?? "").toLowerCase() === "severe"
          ? "severe"
          : String(a.severity ?? "").toLowerCase() === "mild"
            ? "mild"
            : "moderate",
    }));
  const reactionList =
    reactionEntries.length > 0
      ? reactionEntries
      : a.reaction
        ? [{ manifestation: [{ text: a.reaction }], severity: "moderate" }]
        : [];
  return tagged({
    resourceType: "AllergyIntolerance",
    id: stableIds.allergy(a.substance, mrn),
    clinicalStatus: {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical",
          code: "active",
        },
      ],
    },
    verificationStatus: {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification",
          code: "confirmed",
        },
      ],
    },
    type: "allergy",
    criticality: String(a.severity ?? "").toLowerCase() === "severe" ? "high" : "low",
    code: a.substance_snomed
      ? {
          coding: [
            { system: "http://snomed.info/sct", code: a.substance_snomed, display: a.substance },
          ],
          text: a.substance,
        }
      : a.substance_rxcui
        ? {
            coding: [
              {
                system: "http://www.nlm.nih.gov/research/umls/rxnorm",
                code: a.substance_rxcui,
                display: a.substance,
              },
            ],
            text: a.substance,
          }
        : { text: a.substance },
    patient: { reference: `Patient/${mrn}` },
    reaction: reactionList.length > 0 ? reactionList : undefined,
  });
}

// Encode UTF-8 → base64 without depending on Buffer (Deno friendly).
function b64encode(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function buildDocRef(mrn: string, n: any) {
  return tagged({
    resourceType: "DocumentReference",
    id: stableIds.docRef(mrn),
    status: "current",
    type: { text: n.note_type ?? "Clinical note" },
    subject: { reference: `Patient/${mrn}` },
    context: { encounter: [{ reference: `Encounter/${stableIds.encounter(mrn)}` }] },
    date: n.created_at ?? undefined,
    author: n.author ? [{ display: n.author }] : undefined,
    content: [
      {
        attachment: {
          contentType: "text/plain",
          data: b64encode(n.content ?? ""),
          title: n.note_type ?? "Clinical note",
        },
      },
    ],
  });
}

function buildProviderNoteDocRef(mrn: string, n: any) {
  const noteType = n.note_type ?? "Progress Note";
  const authorDisplay =
    [n.author_name, n.author_role].filter(Boolean).join(", ") || n.author_name || "Provider";
  return tagged({
    resourceType: "DocumentReference",
    id: noteStableIds.providerNote(String(n.id)),
    status: "current",
    type: { text: noteType },
    subject: { reference: `Patient/${mrn}` },
    context: { encounter: [{ reference: `Encounter/${stableIds.encounter(mrn)}` }] },
    date: n.signed_at ?? n.created_at ?? undefined,
    author: [{ display: authorDisplay }],
    content: [
      {
        attachment: {
          contentType: "text/plain",
          data: b64encode(n.content ?? ""),
          title: noteType,
        },
      },
    ],
  });
}

function buildShiftNoteDocRef(mrn: string, n: any) {
  const noteType = "Nursing Note (SBAR)";
  const authorDisplay = n.author_nurse || "Nurse";
  const sbarParts = [
    n.sbar_situation ? `S: ${n.sbar_situation}` : null,
    n.sbar_background ? `B: ${n.sbar_background}` : null,
    n.sbar_assessment ? `A: ${n.sbar_assessment}` : null,
    n.sbar_recommendation ? `R: ${n.sbar_recommendation}` : null,
  ].filter(Boolean);
  const body = n.note_text && n.note_text.trim().length > 0 ? n.note_text : sbarParts.join("\n");
  return tagged({
    resourceType: "DocumentReference",
    id: noteStableIds.shiftNote(String(n.id)),
    status: "current",
    type: { text: noteType },
    subject: { reference: `Patient/${mrn}` },
    context: { encounter: [{ reference: `Encounter/${stableIds.encounter(mrn)}` }] },
    date: n.esigned_at ?? n.created_at ?? undefined,
    author: [{ display: authorDisplay }],
    content: [
      {
        attachment: {
          contentType: "text/plain",
          data: b64encode(body ?? ""),
          title: noteType,
        },
      },
    ],
  });
}

/* ---------------- Transaction bundle push -------------------------------- */

async function pushBundle(entries: any[]): Promise<{ ok: boolean; status: number; body: any }> {
  // Dedupe entries by request.url (Type/id). HAPI rejects any transaction
  // Bundle containing two entries with the same resource id
  // ("HAPI-0535: Transaction bundle contains multiple resources with ID"),
  // which happens whenever a patient has two rows that collapse to the
  // same stable id (e.g. two hemoglobin lab_orders → lab-718-7-<mrn>).
  // Keep the last occurrence so the freshest server-side state wins.
  const seen = new Map<string, number>();
  entries.forEach((e, i) => {
    const url = String(e?.request?.url ?? `_noid_${i}`);
    seen.set(url, i);
  });
  const deduped = Array.from(seen.values())
    .sort((a, b) => a - b)
    .map((i) => entries[i]);
  const bundle = { resourceType: "Bundle", type: "transaction", entry: deduped };
  // Bound the upstream call: an unresponsive FHIR server must surface as a
  // per-bundle failure (fail-counted / retried next tick), not stall the
  // whole invocation until the 150s gateway idle timeout.
  let res: Response;
  let text: string;
  try {
    res = await fetch(FHIR_SERVER_URL, {
      method: "POST",
      headers: fhirHeaders(),
      body: JSON.stringify(bundle),
      signal: AbortSignal.timeout(FHIR_PUSH_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (e) {
    const msg = `fetch_failed: ${(e as Error)?.name ?? "Error"}: ${(e as Error)?.message ?? String(e)}`;
    console.error("[pushBundle]", msg, { entryCount: deduped.length });
    return { ok: false, status: 0, body: msg };
  }
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep text */
  }
  // Per-entry inspection: HAPI transaction bundles are atomic, but the
  // per-entry `response.status` reveals WHICH resources landed as create /
  // update / error. Aggregate any non-2xx entry into the failure so a
  // silently-dropped ServiceRequest can no longer masquerade as success.
  let entryOk = true;
  const entryFailures: any[] = [];
  const entryResp = Array.isArray(body?.entry) ? body.entry : [];
  for (let i = 0; i < entryResp.length; i++) {
    const status = String(entryResp[i]?.response?.status ?? "");
    const code = parseInt(status, 10);
    if (!Number.isFinite(code) || code < 200 || code >= 300) {
      entryOk = false;
      entryFailures.push({
        i,
        request: entries[i]?.request?.url,
        status,
        outcome: entryResp[i]?.response?.outcome,
      });
    }
  }
  const ok = res.ok && entryOk;
  if (!ok) {
    console.error(
      "[pushBundle] failures:",
      JSON.stringify({
        httpStatus: res.status,
        entryCount: deduped.length,
        inputEntryCount: entries.length,
        entryFailures: entryFailures.slice(0, 10),
        rawBodyPreview:
          typeof body === "string" ? body.slice(0, 1500) : JSON.stringify(body).slice(0, 1500),
        firstEntryUrls: deduped.slice(0, 5).map((e) => e?.request?.url),
      }),
    );
  }
  return {
    ok,
    status: res.status,
    body: entryFailures.length > 0 ? { httpStatus: res.status, entryFailures, raw: body } : body,
  };
}

function entryFor(res: any) {
  const url = `${res.resourceType}/${res.id}`;
  return { fullUrl: url, resource: res, request: { method: "PUT", url } };
}

/* ---------------- Poll implementations ----------------------------------- */

// NOTE — Invoice/ChargeItem are outbound-only by design, not an oversight.
// spehr is the sole author of billing data: invoices and charge items are
// generated FROM spehr's own clinical/discharge records, and no partner
// account (myspehr, labs-pharm-rad, billing-pophealth) ever originates or
// edits an Invoice/ChargeItem on the FHIR server — billing-pophealth only
// writes PaymentNotice (handled separately, see fhir-inbound-poll and
// handlePaymentNotice in _shared/fhir-ingest.ts). So, unlike
// Appointment/PaymentNotice, there is deliberately NO corresponding entry
// in fhir-inbound-poll's POLL_TARGETS for these two resource types: an
// external edit to a spehr-generated Invoice/ChargeItem is not an expected
// or supported input, and pulling one back in would let a downstream FHIR
// consumer override spehr's own billing record. If a real external billing
// correction workflow is ever introduced, add inbound targets here
// following the PaymentNotice pattern (self-echo skip, upsert by fhir_id).
async function pollInvoices(admin: any) {
  const since = await readState(admin, "outbound_invoice_last_synced_at");
  const cutoff = new Date().toISOString();
  const { data, error } = await admin
    .from("fhir_invoices")
    .select(
      "id, invoice_no, mrn, patient_name, facility_name, status, subtotal, tax, total, currency, issued_at, paid_at, updated_at, payment_origin, discharged_at",
    )
    .gt("updated_at", since)
    .order("updated_at", { ascending: true })
    .limit(BATCH_LIMIT);
  if (error) throw new Error(`invoice query: ${error.message}`);
  const rows = (data ?? []) as any[];
  const stats: any = { since, cutoff, fetched: rows.length, pushed: 0, failed: 0 };
  if (rows.length === 0) {
    await writeState(admin, "outbound_invoice_last_synced_at", cutoff);
    return stats;
  }
  const entries = rows.map((r) => entryFor(buildInvoice(r)));
  const result = await pushBundle(entries);
  if (!result.ok) {
    stats.failed = rows.length;
    stats.error = result.body;
    return stats;
  }
  stats.pushed = rows.length;
  // Rows sorted asc; last row is newest updated_at (raw postgres text —
  // full microsecond precision, so .gt won't re-match it next run).
  await writeState(admin, "outbound_invoice_last_synced_at", rows[rows.length - 1].updated_at);
  return stats;
}

// Push auto-pay-timeout PaymentNotice resources (created directly by the
// `auto_pay_overdue_invoices()` DB function, not through this poller's
// normal builder path) out to the FHIR server. These already carry a
// fully-formed FHIR payload (built in SQL), so this just PUTs the stored
// payload as-is and marks it pushed — no rebuilding needed.
async function pollPaymentNotices(admin: any) {
  const { data, error } = await admin
    .from("fhir_payment_notices")
    .select("id, fhir_id, payload")
    .eq("payment_origin", "auto-pay-timeout")
    .is("fhir_pushed_at", null)
    .order("created_at", { ascending: true })
    .limit(BATCH_LIMIT);
  if (error) throw new Error(`payment notice query: ${error.message}`);
  const rows = (data ?? []) as any[];
  const stats: any = { fetched: rows.length, pushed: 0, failed: 0 };
  if (rows.length === 0) return stats;

  const entries = rows
    .filter((r) => r.payload && r.fhir_id)
    .map((r) => entryFor({ ...r.payload, id: r.fhir_id }));
  const result = await pushBundle(entries);
  if (!result.ok) {
    stats.failed = rows.length;
    stats.error = result.body;
    return stats;
  }
  stats.pushed = rows.length;

  const nowIso = new Date().toISOString();
  const ids = rows.map((r) => r.id);
  const { error: updErr } = await admin
    .from("fhir_payment_notices")
    .update({ fhir_pushed_at: nowIso })
    .in("id", ids);
  if (updErr) {
    stats.markFailed = updErr.message;
  }
  return stats;
}

// See the outbound-only note above pollInvoices — same reasoning applies
// to ChargeItem: spehr generates these from its own encounter/service data,
// no partner account edits them, so there is no inbound target for them.
async function pollChargeItems(admin: any) {
  const since = await readState(admin, "outbound_chargeitem_last_synced_at");
  const cutoff = new Date().toISOString();
  const { data, error } = await admin
    .from("fhir_charge_items")
    .select(
      "id, invoice_id, mrn, charge_code, code_system, description, category, quantity, unit_price, amount, currency, service_date, created_at",
    )
    .gt("created_at", since)
    .order("created_at", { ascending: true })
    .limit(BATCH_LIMIT);
  if (error) throw new Error(`chargeitem query: ${error.message}`);
  const rows = (data ?? []) as any[];
  const stats: any = { since, cutoff, fetched: rows.length, pushed: 0, failed: 0 };
  if (rows.length === 0) {
    await writeState(admin, "outbound_chargeitem_last_synced_at", cutoff);
    return stats;
  }
  // Resolve invoice_no for each row (for `context` reference).
  const invIds = [...new Set(rows.map((r) => r.invoice_id).filter(Boolean))];
  const invMap = new Map<string, string>();
  if (invIds.length > 0) {
    const { data: invs } = await admin
      .from("fhir_invoices")
      .select("id, invoice_no")
      .in("id", invIds);
    for (const i of (invs ?? []) as any[]) invMap.set(String(i.id), String(i.invoice_no));
  }
  const entries = rows.map((r) => entryFor(buildChargeItem(r, invMap.get(String(r.invoice_id)))));
  const result = await pushBundle(entries);
  if (!result.ok) {
    stats.failed = rows.length;
    stats.error = result.body;
    return stats;
  }
  stats.pushed = rows.length;
  await writeState(admin, "outbound_chargeitem_last_synced_at", rows[rows.length - 1].created_at);
  return stats;
}

// Per-row consecutive-failure counter for appointments, mirroring the
// clinical poll's `clinical_failcounts` pattern. Persisted under a single
// `fhir_sync_state` row keyed `appointment_failcounts` as
// `{ counts: { [appointmentId]: n } }`.
const APPT_FAILCOUNT_KEY = "appointment_failcounts";

async function readApptFailCounts(admin: any): Promise<Record<string, number>> {
  const { data } = await admin
    .from("fhir_sync_state")
    .select("value")
    .eq("key", APPT_FAILCOUNT_KEY)
    .maybeSingle();
  const c = (data?.value?.counts ?? {}) as Record<string, number>;
  return typeof c === "object" && c ? c : {};
}

async function writeApptFailCounts(admin: any, counts: Record<string, number>) {
  await admin
    .from("fhir_sync_state")
    .upsert({ key: APPT_FAILCOUNT_KEY, value: { counts } }, { onConflict: "key" });
}

// Ack a batch of successfully-pushed appointment rows: clears
// `needs_fhir_push` via the SECURITY DEFINER RPC, which only touches rows
// whose `updated_at` still matches what we read (so a mid-push local edit
// isn't silently swallowed — that row stays dirty and gets picked up again
// next tick).
async function ackAppointmentPush(admin: any, rows: any[]) {
  if (rows.length === 0) return;
  const p_ids = rows.map((r) => r.id);
  const p_updated = rows.map((r) => r.updated_at);
  const { error } = await admin.rpc("ack_fhir_appointment_push", { p_ids, p_updated });
  if (error) console.error("[pollAppointments] ack_fhir_appointment_push failed", error);
}

async function pollAppointments(admin: any) {
  const { data, error } = await admin
    .from("fhir_appointments")
    .select(
      "id, facility_name, patient_mrn, patient_name, practitioner_name, service_type, description, start_time, end_time, status, comment, updated_at, fhir_id, origin, source_composition_id",
    )
    .eq("needs_fhir_push", true)
    .order("updated_at", { ascending: true })
    .limit(BATCH_LIMIT);
  if (error) throw new Error(`appointment query: ${error.message}`);
  const rows = (data ?? []) as any[];
  const stats: any = { fetched: rows.length, pushed: 0, failed: 0, forceCleared: 0 };
  if (rows.length === 0) return stats;

  const entries = rows.map((r) => entryFor(buildAppointment(r)));
  const batchResult = await pushBundle(entries);

  if (batchResult.ok) {
    stats.pushed = rows.length;
    await ackAppointmentPush(admin, rows);
    return stats;
  }

  // Whole-batch transaction failed (or one bad entry poisoned it) — fall
  // back to per-row PUTs so one bad appointment can't block every other
  // row from reconciling.
  stats.batchError = batchResult.body;
  const failCounts = await readApptFailCounts(admin);
  let failCountsDirty = false;
  const acked: any[] = [];
  for (const row of rows) {
    const rowResult = await pushBundle([entryFor(buildAppointment(row))]);
    if (rowResult.ok) {
      stats.pushed += 1;
      acked.push(row);
      if (failCounts[row.id]) {
        delete failCounts[row.id];
        failCountsDirty = true;
      }
      continue;
    }
    stats.failed += 1;
    const n = (failCounts[row.id] ?? 0) + 1;
    failCounts[row.id] = n;
    failCountsDirty = true;
    if (n >= FAILCOUNT_THRESHOLD) {
      // Force-clear the dirty flag so a single unpushable appointment
      // (e.g. a permanently rejected resource) can't retry forever and
      // starve the rest of the batch on every tick. Guard on updated_at so
      // we don't clobber a fresh local edit that raced with this failure.
      await admin
        .from("fhir_appointments")
        .update({ needs_fhir_push: false })
        .eq("id", row.id)
        .eq("updated_at", row.updated_at);
      delete failCounts[row.id];
      stats.forceCleared += 1;
      await logEvent(admin, {
        mrn: row.patient_mrn ?? "n/a",
        stage: "fhir-outbound-poll:appointment",
        level: "warn",
        message: `Force-clearing needs_fhir_push for appointment ${row.id} after ${n} consecutive failures`,
        meta: { appointmentId: row.id, consecutive_failures: n, error: rowResult.body },
      });
    }
  }
  if (failCountsDirty) await writeApptFailCounts(admin, failCounts);
  await ackAppointmentPush(admin, acked);
  return stats;
}

/* ---------------- Clinical: per-MRN sweep --------------------------------- */

// Larger scan so a single high-traffic table (e.g. ghost medication cascades)
// can't monopolise the mrn set and starve slower tables like patients/notes.
const CLINICAL_SCAN_LIMIT = 2000;

type MrnRow = { mrn: string; oldest: string; newest: string };

// Collect distinct MRNs touched by any clinical change strictly after the
// composite cursor `(cursor.ts, cursor.mrn)`. Per-MRN OLDEST + NEWEST
// updated_at are tracked across all clinical tables. Sort key is
// `(newest ASC, mrn ASC)` — the same key we advance the cursor along,
// so consecutive ticks make strict lexicographic progress even when
// many MRNs share an identical timestamp.
//
// Scan uses `.gte("updated_at", cursor.ts)` (NOT `.gt`) so that MRNs
// still living inside the tied `cursor.ts` bucket but sorting AFTER
// `cursor.mrn` are still discovered on the next tick. The in-code
// filter re-applies the strict composite comparison.
async function collectChangedMrns(
  admin: any,
  cursor: ClinicalCursor,
): Promise<{ selected: MrnRow[]; totalDiscovered: number; eligibleTotal: number }> {
  const byMrn = new Map<string, MrnRow>();

  const bump = (rows: any[]) => {
    for (const r of rows) {
      const mrn = String(r.mrn ?? r.patient_mrn ?? "");
      const ts = r.updated_at as string | undefined;
      if (!mrn || typeof ts !== "string") continue;
      const cur = byMrn.get(mrn);
      if (!cur) byMrn.set(mrn, { mrn, oldest: ts, newest: ts });
      else {
        if (ts < cur.oldest) cur.oldest = ts;
        if (ts > cur.newest) cur.newest = ts;
      }
    }
  };

  const since = cursor.ts;
  const [meds, labs, rads, results, notes, conds, pats, allergies] = await Promise.all([
    admin
      .from("medication_orders")
      .select("patient_mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
    admin
      .from("lab_orders")
      .select("patient_mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
    admin
      .from("radiology_orders")
      .select("patient_mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
    admin
      .from("lab_results")
      .select("mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
    admin
      .from("clinical_notes")
      .select("mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
    admin
      .from("conditions")
      .select("mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
    admin
      .from("patients")
      .select("mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
    admin
      .from("allergies")
      .select("mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
  ]);

  if (meds.error) throw new Error(`meds change scan: ${meds.error.message}`);
  if (labs.error) throw new Error(`labs change scan: ${labs.error.message}`);
  if (rads.error) throw new Error(`radiology change scan: ${rads.error.message}`);
  if (results.error) throw new Error(`lab_results change scan: ${results.error.message}`);
  if (notes.error) throw new Error(`notes change scan: ${notes.error.message}`);
  if (conds.error) throw new Error(`conditions change scan: ${conds.error.message}`);
  if (pats.error) throw new Error(`patients change scan: ${pats.error.message}`);
  if (allergies.error) throw new Error(`allergies change scan: ${allergies.error.message}`);

  bump((meds.data ?? []) as any[]);
  bump((labs.data ?? []) as any[]);
  bump((rads.data ?? []) as any[]);
  bump((results.data ?? []) as any[]);
  bump((notes.data ?? []) as any[]);
  bump((conds.data ?? []) as any[]);
  bump((pats.data ?? []) as any[]);
  bump((allergies.data ?? []) as any[]);

  // provider_notes / shift_notes use patient_mrn — bump() handles both keys.
  const [provNotes, shiftNotes] = await Promise.all([
    admin
      .from("provider_notes")
      .select("patient_mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
    admin
      .from("shift_notes")
      .select("patient_mrn, updated_at")
      .gte("updated_at", since)
      .order("updated_at", { ascending: true })
      .limit(CLINICAL_SCAN_LIMIT),
  ]);
  if (provNotes.error) throw new Error(`provider_notes change scan: ${provNotes.error.message}`);
  if (shiftNotes.error) throw new Error(`shift_notes change scan: ${shiftNotes.error.message}`);
  bump((provNotes.data ?? []) as any[]);
  bump((shiftNotes.data ?? []) as any[]);

  const totalDiscovered = byMrn.size;

  // Strict lex filter on (newest, mrn) > (cursor.ts, cursor.mrn).
  // Using `newest` (not `oldest`) as the sort/cursor key guarantees an
  // MRN with a fresh update always re-qualifies on subsequent ticks,
  // even if we already processed it at an earlier `newest` value.
  const eligible = [...byMrn.values()].filter((r) =>
    cursorGt({ ts: r.newest, mrn: r.mrn }, cursor),
  );
  eligible.sort((a, b) => {
    if (a.newest !== b.newest) return a.newest < b.newest ? -1 : 1;
    return a.mrn < b.mrn ? -1 : 1;
  });
  const selected = eligible.slice(0, CLINICAL_MRN_LIMIT);
  return { selected, totalDiscovered, eligibleTotal: eligible.length };
}

// Build the full FHIR entry list for a single MRN by fetching all of its
// active clinical rows and mapping them through the builders above.
async function buildEntriesForMrn(
  admin: any,
  mrn: string,
): Promise<{ entries: any[]; skipped: string | null }> {
  const [
    patientRes,
    medsRes,
    labsRes,
    radsRes,
    resultsRes,
    notesRes,
    condsRes,
    provNotesRes,
    shiftNotesRes,
    allergiesRes,
    allergyReactionsRes,
  ] = await Promise.all([
    admin
      .from("patients")
      .select(
        "mrn, name, first_name, last_name, dob, gender, biological_sex, phone, address, facility_name, admission_time, discharge_time, status, chief_complaint, diagnosis, room, assigned_department, primary_care_physician",
      )
      .eq("mrn", mrn)
      .maybeSingle(),
    admin
      .from("medication_orders")
      .select(
        "id, drug_name, medication_name, dose, route, status, ordering_physician, ordered_by, administered_at, created_at, updated_at, rxnorm_code, rxnorm_display",
      )
      .eq("patient_mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(200),
    admin
      .from("lab_orders")
      .select(
        "id, test_type, result_value, status, collected_at, created_at, loinc_code, requested_by, ordered_by",
      )
      .eq("patient_mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(80),
    admin
      .from("radiology_orders")
      .select(
        "id, exam_type, modality, body_part, clinical_indication, status, snomed_code, snomed_display, report_text, impression, requested_by, ordered_at, created_at",
      )
      .eq("patient_mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(80),
    admin
      .from("lab_results")
      .select("id, test_name, result_value, unit, reference_range, flag, created_at")
      .eq("mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(80),
    admin
      .from("clinical_notes")
      .select("id, note_type, author, content, created_at")
      .eq("mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(20),
    admin
      .from("conditions")
      .select(
        "display_text, snomed_code, snomed_display, icd10_code, icd10_display, category, verification_status, clinical_status, coded_at, created_at",
      )
      .eq("mrn", mrn)
      .order("coded_at", { ascending: false })
      .limit(20),
    admin
      .from("provider_notes")
      .select("id, note_type, author_name, author_role, content, signed_at, created_at")
      .eq("patient_mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(50),
    admin
      .from("shift_notes")
      .select(
        "id, author_nurse, note_text, sbar_situation, sbar_background, sbar_assessment, sbar_recommendation, esigned_at, created_at",
      )
      .eq("patient_mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(50),
    admin
      .from("allergies")
      .select("id, substance, reaction, severity, substance_rxcui, substance_snomed")
      .eq("mrn", mrn)
      .limit(40),
    admin
      .from("allergy_reactions")
      .select("allergy_id, manifestation, severity, snomed_code, snomed_display")
      .eq("mrn", mrn)
      .limit(80),
  ]);

  const patient = (patientRes as any)?.data;
  if (!patient) return { entries: [], skipped: "no_patient_row" };

  const entries: any[] = [];
  entries.push(entryFor(buildPatientResource(patient)));
  entries.push(entryFor(buildEncounterResource(patient)));

  // Chief-complaint / HPI Condition (mirrors client's `cond-hpi-{mrn}`).
  if (patient.chief_complaint) {
    entries.push(
      entryFor(
        buildCondition(
          mrn,
          {
            display_text: patient.chief_complaint,
            verification_status: "provisional",
            coded_at: patient.admission_time,
          },
          {
            type: "hpi",
            verification: "provisional",
            recordedDate: patient.admission_time ?? null,
          },
        ),
      ),
    );
  }

  // Additional coded conditions from the `conditions` table.
  let condCounter = 0;
  for (const c of ((condsRes as any)?.data ?? []) as any[]) {
    const token = c.snomed_code
      ? `snomed-${String(c.snomed_code)
          .replace(/[^A-Za-z0-9]/g, "")
          .slice(0, 20)}`
      : c.icd10_code
        ? `icd-${String(c.icd10_code)
            .replace(/[^A-Za-z0-9]/g, "")
            .slice(0, 20)}`
        : `pmh-${++condCounter}`;
    entries.push(
      entryFor(
        buildCondition(mrn, c, {
          type: token,
          verification: "confirmed",
          recordedDate: c.coded_at ?? c.created_at ?? null,
        }),
      ),
    );
  }

  // Allergies: one AllergyIntolerance per `allergies` row, with any linked
  // `allergy_reactions` rows folded in as reaction.manifestation.
  const reactionsByAllergyId = new Map<string, any[]>();
  for (const rx of ((allergyReactionsRes as any)?.data ?? []) as any[]) {
    const arr = reactionsByAllergyId.get(rx.allergy_id) ?? [];
    arr.push(rx);
    reactionsByAllergyId.set(rx.allergy_id, arr);
  }
  for (const a of ((allergiesRes as any)?.data ?? []) as any[]) {
    if (!a?.substance) continue;
    entries.push(entryFor(buildAllergyIntolerance(mrn, a, reactionsByAllergyId.get(a.id) ?? [])));
  }

  // Medications: emit BOTH MedicationRequest (order intent) AND
  // MedicationAdministration (for rows that reached "Administered"). Dedupe
  // by drug+dose to avoid two identical Requests when the same admission
  // template inserts the same row twice.
  const seenMed = new Set<string>();
  for (const m of ((medsRes as any)?.data ?? []) as any[]) {
    const drug = m.drug_name ?? m.medication_name ?? m.drug ?? "medication";
    const key = `${drug}|${m.dose ?? ""}`.toLowerCase();
    if (seenMed.has(key)) continue;
    seenMed.add(key);
    entries.push(entryFor(buildMedRequest(mrn, m)));
    const raw = String(m.status ?? "").toLowerCase();
    if (raw === "administered" || raw === "completed" || raw === "given") {
      entries.push(entryFor(buildMedAdmin(mrn, m)));
    }
  }

  // Labs: prefer the reported row on lab_orders when it has a result_value,
  // and additionally emit any lab_results rows keyed by their own test_name.
  const seenLab = new Set<string>();
  for (const l of ((labsRes as any)?.data ?? []) as any[]) {
    const key = `${(l.test_type ?? "").toLowerCase()}|${l.loinc_code ?? ""}`;
    if (seenLab.has(key)) continue;
    seenLab.add(key);
    // Placer intent — every order gets a ServiceRequest, whether resulted or not.
    entries.push(entryFor(buildLabServiceRequest(mrn, l)));
    // Filler result — Observation still emitted exactly as before.
    entries.push(
      entryFor(buildLabObservation(mrn, withLabResult(l, (resultsRes as any)?.data ?? []))),
    );
  }
  for (const r of ((resultsRes as any)?.data ?? []) as any[]) {
    const key = `${(r.test_name ?? "").toLowerCase()}|`;
    if (seenLab.has(key)) continue;
    seenLab.add(key);
    entries.push(entryFor(buildLabObservation(mrn, r)));
  }

  // Radiology — placer ServiceRequest per row (imaging category, SNOMED code).
  // Each row is its own distinct order (a patient can have two chest
  // X-rays for two different clinical questions), so dedup by the row's
  // OWN id, not by exam_type/snomed_code — deduping on the latter silently
  // dropped every repeat study of the same exam type.
  const seenRad = new Set<string>();
  for (const r of ((radsRes as any)?.data ?? []) as any[]) {
    const key = String(r.id ?? `${(r.exam_type ?? "").toLowerCase()}|${r.snomed_code ?? ""}`);
    if (seenRad.has(key)) continue;
    seenRad.add(key);
    entries.push(entryFor(buildRadiologyServiceRequest(mrn, r)));
  }

  // Notes: the client hook writes a single DocumentReference keyed
  // `docref-{mrn}` (most recent note wins). Match that.
  const latestNote = (((notesRes as any)?.data ?? []) as any[])[0];
  if (latestNote) entries.push(entryFor(buildDocRef(mrn, latestNote)));

  // Per-row DocumentReferences for provider progress notes (stable id
  // `docref-provider-note-<id>`) and nurse SBAR shift notes
  // (`docref-shift-note-<id>`). These are additive to the consolidated H&P
  // docref above; distinct stable ids keep re-polls idempotent.
  for (const pn of ((provNotesRes as any)?.data ?? []) as any[]) {
    if (!pn?.id) continue;
    entries.push(entryFor(buildProviderNoteDocRef(mrn, pn)));
  }
  for (const sn of ((shiftNotesRes as any)?.data ?? []) as any[]) {
    if (!sn?.id) continue;
    entries.push(entryFor(buildShiftNoteDocRef(mrn, sn)));
  }

  return { entries, skipped: null };
}

// What the poll last delivered per patient. A failed read only means a full send.
async function readPushHashes(
  admin: any,
  mrns: string[],
): Promise<Map<string, Record<string, string>>> {
  const { data, error } = await admin
    .from("fhir_push_hashes")
    .select("mrn, hashes")
    .in("mrn", mrns);
  if (error) console.warn("[fhir-outbound-poll] push hashes read failed", error.message);
  return new Map(((data ?? []) as any[]).map((r) => [r.mrn, r.hashes ?? {}]));
}

async function writePushHashes(admin: any, mrn: string, hashes: Record<string, string>) {
  const { error } = await admin
    .from("fhir_push_hashes")
    .upsert({ mrn, hashes, pushed_at: new Date().toISOString() }, { onConflict: "mrn" });
  if (error) console.warn("[fhir-outbound-poll] push hashes write failed", mrn, error.message);
}

async function pollClinical(admin: any) {
  const cursor = await readClinicalCursor(admin);
  const cutoff = new Date().toISOString();
  const stats: any = {
    since: cursor.ts,
    sinceMrn: cursor.mrn,
    cutoff,
    discovered: 0,
    eligible: 0,
    mrns: 0,
    entries: 0,
    unchanged: 0,
    pushed: 0,
    failed: 0,
    skipped: [] as any[],
  };

  const { selected, totalDiscovered, eligibleTotal } = await collectChangedMrns(admin, cursor);
  stats.discovered = totalDiscovered;
  stats.eligible = eligibleTotal;
  stats.mrns = selected.length;

  if (selected.length === 0) {
    // No eligible work — bump the cursor to `cutoff` so we don't rescan
    // the same window on every tick. Clear the mrn tiebreaker since
    // there's nothing left in the (cursor.ts) bucket by definition.
    const newCursor: ClinicalCursor = { ts: cutoff, mrn: "" };
    await writeClinicalCursor(admin, newCursor);
    stats.cursorTo = newCursor;
    return stats;
  }

  // Process in (newest ASC, mrn ASC) order. The cursor advances
  // monotonically along the composite (newest, mrn) key, so batch
  // boundaries within a tied ts bucket are safe: the next tick resumes
  // from the last-processed (newest, mrn) and picks up strictly later
  // MRNs in the same bucket via `mrn > cursor.mrn`.
  const failCounts = await readFailCounts(admin);
  const delivered = await readPushHashes(
    admin,
    selected.map((r) => r.mrn),
  );
  let failCountsDirty = false;
  let lastAdvanced: ClinicalCursor | null = null;
  let hardStop = false;
  for (const row of selected) {
    if (hardStop) break;
    const mrn = row.mrn;
    let built: { entries: any[]; skipped: string | null } | null = null;
    let failureReason: string | null = null;
    try {
      built = await buildEntriesForMrn(admin, mrn);
    } catch (e) {
      failureReason = `build_error: ${(e as Error).message}`;
    }
    if (!failureReason && built && !built.skipped && built.entries.length > 0) {
      // Only what the FHIR server does not have yet.
      const { changed, hashes } = diffEntries(built.entries, delivered.get(mrn));
      stats.entries += changed.length;
      if (changed.length === 0) stats.unchanged += 1;
      const result = changed.length
        ? await pushBundle(changed)
        : { ok: true, status: 200, body: null };
      if (result.ok) {
        if (changed.length) await writePushHashes(admin, mrn, hashes);
      } else {
        // Forget what was delivered, so the next try sends the whole chart.
        await writePushHashes(admin, mrn, {});
        delivered.delete(mrn);
        failureReason = `push_${result.status}: ${typeof result.body === "string" ? result.body : JSON.stringify(result.body).slice(0, 400)}`;
      }
    }

    if (failureReason) {
      stats.failed += 1;
      stats.skipped.push({ mrn, reason: failureReason });
      const n = (failCounts[mrn] ?? 0) + 1;
      failCounts[mrn] = n;
      failCountsDirty = true;
      if (n >= FAILCOUNT_THRESHOLD) {
        // Force-advance past this MRN so a single unbuildable/unsyncable
        // patient can't freeze the entire cursor forever.
        await logEvent(admin, {
          mrn,
          stage: "fhir-outbound-poll:clinical",
          level: "warn",
          message: `Force-advancing cursor past ${mrn} after ${n} consecutive failures: ${failureReason}`,
          meta: { mrn, consecutive_failures: n, cursor_ts: row.newest, reason: failureReason },
        });
        delete failCounts[mrn];
        lastAdvanced = { ts: row.newest, mrn: row.mrn };
        continue;
      }
      hardStop = true;
      continue;
    }

    if (built?.skipped || (built && built.entries.length === 0)) {
      stats.skipped.push({ mrn, reason: built?.skipped ?? "no_entries" });
      if (failCounts[mrn]) {
        delete failCounts[mrn];
        failCountsDirty = true;
      }
      lastAdvanced = { ts: row.newest, mrn: row.mrn };
      continue;
    }

    stats.pushed += 1;
    if (failCounts[mrn]) {
      delete failCounts[mrn];
      failCountsDirty = true;
    }
    lastAdvanced = { ts: row.newest, mrn: row.mrn };
  }
  if (failCountsDirty) await writeFailCounts(admin, failCounts);
  stats.failCounts = failCounts;

  const newCursor: ClinicalCursor = lastAdvanced ?? cursor;
  // Never regress the cursor.
  const finalCursor: ClinicalCursor = cursorGt(newCursor, cursor) ? newCursor : cursor;
  await writeClinicalCursor(admin, finalCursor);
  stats.cursorTo = finalCursor;
  return stats;
}

// Postgres text ts has microsecond precision. Subtract 1µs so the next scan's
// `.gt()` re-includes the row at `ts`.
function subtractOneMicrosecond(ts: string): string {
  const m = /^(.*\.)(\d{1,6})(.*)$/.exec(ts);
  if (!m) {
    const d = new Date(ts);
    return isNaN(d.getTime()) ? ts : new Date(d.getTime() - 1).toISOString();
  }
  const digits = m[2].padEnd(6, "0");
  const n = BigInt(digits) - 1n;
  if (n < 0n) {
    const d = new Date(ts);
    return isNaN(d.getTime()) ? ts : new Date(d.getTime() - 1).toISOString();
  }
  return `${m[1]}${n.toString().padStart(6, "0")}${m[3]}`;
}

/* ---------------- Entry point ------------------------------------------- */

// auto_doc_logs columns: mrn, stage, level, message, meta, created_by_type.
// (Previous shape used run_id/step/status/payload — none of which exist on
// this table — so every log write silently failed.)
async function logEvent(admin: any, payload: any) {
  try {
    const mrn = typeof payload?.mrn === "string" && payload.mrn.length ? payload.mrn : "n/a";
    const stage = typeof payload?.stage === "string" ? payload.stage : "fhir-outbound-poll";
    const level =
      typeof payload?.level === "string"
        ? payload.level
        : payload?.ok === false || payload?.error
          ? "error"
          : "info";
    const message =
      typeof payload?.message === "string"
        ? payload.message
        : payload?.error
          ? String(payload.error)
          : "fhir-outbound-poll tick";
    const meta = payload?.meta ?? payload;
    await admin.from("auto_doc_logs").insert({
      mrn,
      stage,
      level,
      message,
      meta,
      created_by_type: "automation",
    });
  } catch (e) {
    console.warn("[fhir-outbound-poll] logEvent failed", e);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST" && req.method !== "GET") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }
  if (!FHIR_SERVER_URL || !FHIR_BEARER_TOKEN) {
    return json({ ok: false, error: "FHIR_SERVER_URL/FHIR_BEARER_TOKEN not configured" }, 500);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const invoice = await pollInvoices(admin);
    const paymentNotice = await pollPaymentNotices(admin);
    const chargeItem = await pollChargeItems(admin);
    const appointment = await pollAppointments(admin);
    // Clinical push runs last so a slow/blocked FHIR write on many entries
    // never delays billing (which is the tighter demo dependency).
    const clinical = await pollClinical(admin);
    const result = {
      ok: true,
      ranAt: new Date().toISOString(),
      invoice,
      paymentNotice,
      chargeItem,
      appointment,
      clinical,
    };
    await logEvent(admin, result);
    return json(result);
  } catch (e) {
    const err = { ok: false, error: (e as Error).message };
    console.error("[fhir-outbound-poll]", e);
    await logEvent(admin, err);
    return json(err, 500);
  }
});
