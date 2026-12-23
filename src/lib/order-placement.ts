/**
 * The one way order entry places an order: the order basket (src/lib/order-basket.ts), which the chart, the physician
 * board, the panels and the suggested order sets all sign through. A duplicate check, the insert the queues already
 * read, then coding.
 */
import { supabase } from "@/integrations/supabase/client";
import { autoCodeLab, autoCodeMedication } from "@/lib/auto-code";
import { confirmDuplicateOrder, findRecentDuplicateOrder } from "@/lib/duplicate-order-guard";
import { alertFamily, riskScoreFor, type FireInput } from "@/lib/safety-alerts-engine";
import { isReason } from "@/lib/order-basket";
import { resolveConcept, type ResolvedConcept } from "@/lib/terminology-resolver";

export type OrderPatient = {
  id?: string | null;
  mrn: string;
  name: string;
  facility: string | null;
  /** The clinical reason: diagnosis, else chief complaint. */
  indication: string | null;
};

/** The order as the database stored it: its status is the safety gate's answer, not what was asked for. */
export type PlacedOrder = {
  id: string;
  status: string;
  /** False when the order was stored without its extra details (the columns are not in this database yet). */
  detailsSaved: boolean;
};

/** Null when an identical order was placed moments ago and the orderer did not accept a duplicate. */
export type Placed = PlacedOrder | null;

/** Asked when an identical order was placed in the last few minutes; true orders it again. */
type OnDuplicate = (ageSeconds: number) => boolean;

type OrderTable = "medication_orders" | "lab_orders" | "radiology_orders";

/** "column not found": PostgREST's schema cache (PGRST204) or Postgres (42703). */
export const isMissingColumn = (e: { code?: string } | null) =>
  e?.code === "PGRST204" || e?.code === "42703";

/**
 * Insert an order with the details added by 20261223110000_order_favorites.sql (duration, priority ...). While that
 * migration is not applied the order is still placed, without them, and the caller is told.
 */
async function insertOrder(
  table: OrderTable,
  row: Record<string, unknown>,
  details: Record<string, string | null>,
): Promise<PlacedOrder> {
  const given = Object.fromEntries(Object.entries(details).filter(([, v]) => v));
  const insert = (r: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one insert for three distinct generated row types
    (supabase.from(table) as any).insert(r).select("id, status").single();
  let { data, error } = await insert({ ...row, ...given });
  let detailsSaved = true;
  if (isMissingColumn(error) && Object.keys(given).length > 0) {
    detailsSaved = false;
    ({ data, error } = await insert(row));
  }
  if (error) throw error;
  return { id: data.id, status: data.status ?? "", detailsSaved };
}

export async function placeLabOrder(
  p: OrderPatient,
  test: {
    name: string;
    loinc?: string;
    codingSource?: string;
    source?: string;
    priority?: string;
    specimen?: string;
  },
  clinician: string,
  onDuplicate: OnDuplicate = confirmDuplicateOrder,
): Promise<Placed> {
  const dup = await findRecentDuplicateOrder({
    mrn: p.mrn,
    table: "lab_orders",
    matchColumns: { test_type: test.name },
  });
  if (dup.isDuplicate && !onDuplicate(dup.ageSeconds ?? 0)) return null;
  const placed = await insertOrder(
    "lab_orders",
    {
      patient_mrn: p.mrn,
      patient_name: p.name,
      facility_name: p.facility ?? "Memorial Hospital",
      requested_by: clinician,
      test_type: test.name,
      clinical_condition: p.indication,
      status: "Ordered",
      ordered_by: "Human",
      source: test.source ?? "patient-orders",
      ...(test.loinc
        ? {
            loinc_code: test.loinc,
            loinc_display: test.name,
            coding_source: test.codingSource ?? "order-set",
            coded_at: new Date().toISOString(),
          }
        : {}),
    },
    { priority: test.priority ?? null, specimen: test.specimen ?? null },
  ).catch((e) => {
    throw e?.code === "23505"
      ? new Error(`${test.name} already has an order for this patient that is not resulted yet.`)
      : e;
  });
  if (!test.loinc)
    autoCodeLab(test.name, { resourceId: placed.id, mrn: p.mrn, resolver: "patient-orders" });
  return placed;
}

export type MedicationOrderInput = {
  name: string;
  /** RxNorm, when the prescriber picked a coded drug. */
  code?: string | null;
  codeDisplay?: string | null;
  codingSource?: string;
  dose: string;
  route: string;
  frequency: string;
  /** "7 days", "3 doses"; empty means until discontinued. */
  duration?: string;
  indication?: string;
};

/**
 * Place a medication order. `alerts` are the interruptive alerts the prescriber was shown (previewMedicationOrder):
 * with any, a reason is required, and each is recorded as that person's override of THIS order before the order is
 * inserted. The database accepts nothing else: without it the order is held (medication_safety_gate).
 */
export async function placeMedicationOrder(
  p: OrderPatient,
  med: MedicationOrderInput,
  opts: {
    clinician: string;
    status: "Ordered" | "PENDING_VERIFICATION";
    orderedBy: string;
    alerts: FireInput[];
    overrideReason?: string;
    onDuplicate?: OnDuplicate;
  },
): Promise<Placed> {
  const reason = (opts.overrideReason ?? "").trim();
  if (opts.alerts.length > 0 && !isReason(reason))
    throw new Error("A reason is required to order past a safety alert");
  const dup = await findRecentDuplicateOrder({
    mrn: p.mrn,
    table: "medication_orders",
    matchColumns: {
      medication_name: med.name,
      dose: med.dose,
      route: med.route,
      frequency: med.frequency,
    },
  });
  if (dup.isDuplicate && !(opts.onDuplicate ?? confirmDuplicateOrder)(dup.ageSeconds ?? 0))
    return null;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  if (opts.alerts.length > 0) {
    const { error } = await supabase.from("clinical_safety_alerts").insert(
      opts.alerts.map((a) => ({
        mrn: p.mrn,
        patient_name: p.name,
        facility_name: p.facility,
        kind: a.kind,
        drug: a.drug,
        drug_b: a.drug_b ?? null,
        allergy_name: a.allergy_name ?? null,
        family: alertFamily(a),
        severity: "high",
        status: "Overridden",
        decided_by: opts.clinician,
        decided_at: now,
        rationale: reason,
        risk_score: riskScoreFor(a),
        medication_order_id: id,
        rule_id: a.ruleKey,
        created_by_type: "human" as const,
      })),
    );
    if (error) throw new Error(`The override could not be recorded: ${error.message}`);
  }
  const order = {
    id,
    patient_id: p.id ?? null,
    patient_mrn: p.mrn,
    mrn: p.mrn,
    patient_name: p.name,
    facility_name: p.facility ?? "Memorial Hospital",
    drug_name: med.name,
    medication_name: med.name,
    dose: med.dose,
    route: med.route,
    frequency: med.frequency,
    status: opts.status,
    ordered_by: opts.orderedBy,
    ordering_physician: opts.clinician,
    rxnorm_code: med.code || null,
    rxnorm_display: med.code ? (med.codeDisplay ?? med.name) : null,
    coding_source: med.code ? (med.codingSource ?? "cpoe-picker") : null,
    coded_at: med.code ? now : null,
  };
  let placed: PlacedOrder;
  try {
    placed = await insertOrder("medication_orders", order, {
      duration: med.duration?.trim() || null,
      indication: med.indication?.trim() || null,
    });
  } catch (error) {
    if (opts.alerts.length > 0)
      await supabase
        .from("clinical_safety_alerts")
        .update({ status: "Rejected", rationale: `Order not placed. Reason given: ${reason}` })
        .eq("medication_order_id", id);
    throw (error as { code?: string })?.code === "23505"
      ? new Error(
          `${med.name} already has an order for this patient that is not finished (waiting, held or rejected).`,
        )
      : error;
  }
  if (opts.alerts.length > 0) {
    const { error: auditErr } = await supabase.from("cds_overrides").insert(
      opts.alerts.map((a) => ({
        mrn: p.mrn,
        alert_type: a.kind,
        severity: "high",
        drug_name: a.drug,
        condition_name: a.drug_b ?? a.allergy_name ?? null,
        reason,
        physician_name: opts.clinician,
        fired_at: now,
        decision: "Overridden",
        patient_name: p.name,
        facility_name: p.facility,
        risk_score: riskScoreFor(a),
      })),
    );
    if (auditErr) console.warn("[orders] override audit row not saved", auditErr.message);
  }
  if (!med.code)
    void autoCodeMedication(med.name, {
      resourceId: id,
      mrn: p.mrn,
      resolver: "patient-orders",
    });
  return placed;
}

export type ImagingExam = {
  exam: string;
  modality: "XR" | "CT" | "MRI" | "US";
  bodyPart: string;
  snomed: string;
  snomedDisplay: string;
};

// SNOMED CT procedure codes for common imaging studies. Internal consistency
// matters more than perfect real-world accuracy — the partner Imaging center
// keys result DiagnosticReports back to us via `basedOn` on the ServiceRequest,
// not by matching these codes.
export const RADIOLOGY_CATALOG: ImagingExam[] = [
  {
    exam: "Chest X-ray",
    modality: "XR",
    bodyPart: "Chest",
    snomed: "399208008",
    snomedDisplay: "Plain chest X-ray",
  },
  {
    exam: "Knee X-ray",
    modality: "XR",
    bodyPart: "Knee",
    snomed: "168731009",
    snomedDisplay: "Plain X-ray of knee",
  },
  {
    exam: "CT Head",
    modality: "CT",
    bodyPart: "Head",
    snomed: "169069000",
    snomedDisplay: "Computed tomography of head",
  },
  {
    exam: "CT Chest",
    modality: "CT",
    bodyPart: "Chest",
    snomed: "169070004",
    snomedDisplay: "Computed tomography of chest",
  },
  {
    exam: "CT Abdomen/Pelvis",
    modality: "CT",
    bodyPart: "Abdomen/Pelvis",
    snomed: "169071000",
    snomedDisplay: "Computed tomography of abdomen and pelvis",
  },
  {
    exam: "MRI Brain",
    modality: "MRI",
    bodyPart: "Brain",
    snomed: "241601008",
    snomedDisplay: "MRI of brain",
  },
  {
    exam: "MRI Spine",
    modality: "MRI",
    bodyPart: "Spine",
    snomed: "241645009",
    snomedDisplay: "MRI of spine",
  },
  {
    exam: "Abdominal Ultrasound",
    modality: "US",
    bodyPart: "Abdomen",
    snomed: "45036003",
    snomedDisplay: "Ultrasonography of abdomen",
  },
];

/** The catalog exam for an order-set imaging line, by SNOMED code, else by its name. Pure. */
export function imagingExamFor(code: string | undefined, display: string): ImagingExam | null {
  const d = display.toLowerCase();
  return (
    RADIOLOGY_CATALOG.find((e) => code && e.snomed === code) ??
    RADIOLOGY_CATALOG.find((e) => d.includes(e.exam.toLowerCase())) ??
    null
  );
}

function slugifyExam(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The FHIR request the partner imaging centre receives. Stable id per (mrn, exam), so a re-send updates it. */
export function imagingServiceRequest(o: {
  mrn: string;
  exam: string;
  snomed: string | null;
  snomedDisplay: string | null;
  indication: string;
  icd10?: ResolvedConcept | null;
  priority?: string | null;
  requester: string;
  status: "active" | "revoked";
}) {
  return {
    resourceType: "ServiceRequest",
    id: `radsvc-${o.mrn}-${slugifyExam(o.exam)}`,
    meta: { tag: [{ system: "urn:spehr:source", code: "spehr" }] },
    status: o.status,
    intent: "order",
    ...(o.priority ? { priority: o.priority.toLowerCase() } : {}),
    category: [
      { coding: [{ system: "http://snomed.info/sct", code: "363679005", display: "Imaging" }] },
    ],
    code: {
      ...(o.snomed
        ? {
            coding: [
              {
                system: "http://snomed.info/sct",
                code: o.snomed,
                display: o.snomedDisplay ?? o.exam,
              },
            ],
          }
        : {}),
      text: o.exam,
    },
    subject: { reference: `Patient/${o.mrn}` },
    reasonCode: [
      {
        text: o.indication,
        ...(o.icd10
          ? {
              coding: [
                {
                  system: "http://hl7.org/fhir/sid/icd-10-cm",
                  code: o.icd10.code,
                  display: o.icd10.display,
                },
              ],
            }
          : {}),
      },
    ],
    authoredOn: new Date().toISOString(),
    requester: { display: o.requester },
  };
}

export async function pushImagingRequest(
  req: ReturnType<typeof imagingServiceRequest>,
): Promise<void> {
  const { error } = await supabase.functions.invoke("fhir-proxy", {
    body: { method: "PUT", path: `/ServiceRequest/${req.id}`, body: req },
  });
  if (error) throw error;
}

/** Null when an identical order was placed moments ago and the orderer did not accept a duplicate. */
export async function placeImagingOrder(
  p: OrderPatient,
  chosen: ImagingExam,
  opts: {
    indication: string;
    /** True with, false without, null not stated (the report then says). */
    contrast?: boolean | null;
    priority?: string;
    clinician: string;
    onDuplicate?: OnDuplicate;
  },
): Promise<Placed> {
  const mrn = p.mrn;
  const indication = opts.indication.trim();
  if (!indication) throw new Error("Radiology orders must include a clinical reason.");
  // Same patient and exam within a short window is almost certainly a double submit, not two orders.
  const dup = await findRecentDuplicateOrder({
    mrn,
    table: "radiology_orders",
    matchColumns: { exam_type: chosen.exam },
  });
  if (dup.isDuplicate && !(opts.onDuplicate ?? confirmDuplicateOrder)(dup.ageSeconds ?? 0))
    return null;
  const placed = await insertOrder(
    "radiology_orders",
    {
      patient_mrn: mrn,
      patient_name: p.name,
      facility_name: p.facility,
      requested_by: opts.clinician,
      exam_type: chosen.exam,
      modality: chosen.modality,
      body_part: chosen.bodyPart,
      clinical_indication: indication,
      status: "ordered",
      snomed_code: chosen.snomed,
      snomed_display: chosen.snomedDisplay,
      // Drives the CPT for CT abdomen/pelvis (74177 with, 74176 without).
      contrast: opts.contrast ?? null,
      source: "spehr",
      created_by_type: "human",
    },
    { priority: opts.priority ?? null },
  );
  void finishImagingOrder(p, chosen, placed.id, { ...opts, indication });
  return placed;
}

/** After the order exists, and never undoing it: code its indication and send it to the imaging centre. */
async function finishImagingOrder(
  p: OrderPatient,
  chosen: ImagingExam,
  id: string,
  opts: { indication: string; priority?: string; clinician: string },
): Promise<void> {
  let coded: ResolvedConcept | null = null;
  try {
    coded = await resolveConcept(opts.indication, "ICD10CM", {
      resourceType: "radiology_order",
      resourceId: id,
      mrn: p.mrn,
      resolver: "radiology-order-panel",
    });
    if (coded)
      await supabase
        .from("radiology_orders")
        .update({
          indication_icd10_code: coded.code,
          indication_icd10_display: coded.display,
          indication_icd10_confidence: coded.confidence,
        })
        .eq("id", id);
  } catch (e) {
    console.warn("[radiology] ICD-10 resolution failed", e instanceof Error ? e.message : e);
  }
  try {
    const req = imagingServiceRequest({
      mrn: p.mrn,
      exam: chosen.exam,
      snomed: chosen.snomed,
      snomedDisplay: chosen.snomedDisplay,
      indication: opts.indication,
      icd10: coded,
      priority: opts.priority,
      requester: opts.clinician,
      status: "active",
    });
    // The order may have been discontinued while its indication was being coded.
    const { data: now } = await supabase
      .from("radiology_orders")
      .select("status")
      .eq("id", id)
      .maybeSingle();
    if (/^cancel/i.test(now?.status ?? "")) return;
    await pushImagingRequest(req);
    await supabase.from("radiology_orders").update({ svcreq_fhir_id: req.id }).eq("id", id);
  } catch (e) {
    console.warn("[radiology] FHIR push failed", e instanceof Error ? e.message : e);
  }
}
