/**
 * The one way order entry places an order, shared by the chart's order dialog, the physician board and "Order
 * selected" on a suggested order set: a duplicate check, the insert the queues already read, then coding.
 */
import { supabase } from "@/integrations/supabase/client";
import { autoCodeLab, autoCodeMedication } from "@/lib/auto-code";
import { confirmDuplicateOrder, findRecentDuplicateOrder } from "@/lib/duplicate-order-guard";
import { alertFamily, riskScoreFor, type FireInput } from "@/lib/safety-alerts-engine";
import { resolveConcept, type ResolvedConcept } from "@/lib/terminology-resolver";

export type OrderPatient = {
  id?: string | null;
  mrn: string;
  name: string;
  facility: string | null;
  /** The clinical reason: diagnosis, else chief complaint. */
  indication: string | null;
};

/** False when the orderer backed out at the duplicate question. */
export type Placed = boolean;

export async function placeLabOrder(
  p: OrderPatient,
  test: { name: string; loinc?: string },
  clinician: string,
): Promise<Placed> {
  const dup = await findRecentDuplicateOrder({
    mrn: p.mrn,
    table: "lab_orders",
    matchColumns: { test_type: test.name },
  });
  if (dup.isDuplicate && !confirmDuplicateOrder(dup.ageSeconds ?? 0)) return false;
  const { data, error } = await supabase
    .from("lab_orders")
    .insert({
      patient_mrn: p.mrn,
      patient_name: p.name,
      facility_name: p.facility ?? "Memorial Hospital",
      requested_by: clinician,
      test_type: test.name,
      clinical_condition: p.indication,
      status: "Ordered",
      ordered_by: "Human",
      source: "patient-orders",
      ...(test.loinc
        ? {
            loinc_code: test.loinc,
            loinc_display: test.name,
            coding_source: "order-set",
            coded_at: new Date().toISOString(),
          }
        : {}),
    })
    .select("id")
    .single();
  if (error) throw error;
  if (!test.loinc)
    autoCodeLab(test.name, { resourceId: data.id, mrn: p.mrn, resolver: "patient-orders" });
  return true;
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
  },
): Promise<Placed> {
  const reason = (opts.overrideReason ?? "").trim();
  if (opts.alerts.length > 0 && !reason)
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
  if (dup.isDuplicate && !confirmDuplicateOrder(dup.ageSeconds ?? 0)) return false;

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
  const { error } = await supabase.from("medication_orders").insert({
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
  });
  if (error) {
    if (opts.alerts.length > 0)
      await supabase
        .from("clinical_safety_alerts")
        .update({ status: "Rejected", rationale: `Order not placed. Reason given: ${reason}` })
        .eq("medication_order_id", id);
    throw error.code === "23505"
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
  return true;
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

/** Returns the new order's id, or null when the orderer backed out at the duplicate question. */
export async function placeImagingOrder(
  p: OrderPatient,
  chosen: ImagingExam,
  opts: { indication: string; withContrast?: boolean; clinician: string },
): Promise<string | null> {
  const mrn = p.mrn;
  const trimmed = opts.indication.trim();
  if (!trimmed) throw new Error("Radiology orders must include a clinical reason.");
  // Duplicate-order guard: same patient + same exam type within a
  // short window almost certainly means a double-click/double-submit,
  // not two genuinely separate orders.
  const dup = await findRecentDuplicateOrder({
    mrn,
    table: "radiology_orders",
    matchColumns: { exam_type: chosen.exam },
  });
  if (dup.isDuplicate && !confirmDuplicateOrder(dup.ageSeconds ?? 0)) {
    return null;
  }
  const { data, error } = await supabase
    .from("radiology_orders")
    .insert({
      patient_mrn: mrn,
      patient_name: p.name,
      facility_name: p.facility,
      requested_by: opts.clinician,
      exam_type: chosen.exam,
      modality: chosen.modality,
      body_part: chosen.bodyPart,
      clinical_indication: trimmed,
      status: "ordered",
      snomed_code: chosen.snomed,
      snomed_display: chosen.snomedDisplay,
      source: "spehr",
      created_by_type: "human",
    })
    .select("id")
    .single();
  if (error) throw error;

  // Best-effort, like the ICD-10 stamp below: record "with contrast"
  // on CT orders (drives CT abdomen/pelvis 74177 vs 74176 billing).
  if (chosen.modality === "CT" && opts.withContrast && data.id) {
    const { error: contrastErr } = await supabase
      .from("radiology_orders")
      .update({ contrast: true })
      .eq("id", data.id);
    if (contrastErr) console.warn("[radiology] contrast flag not saved", contrastErr.message);
  }

  // Best-effort: resolve the free-text clinical indication to ICD-10
  // via UMLS. Runs after the insert so we can stamp the row; won't
  // block the toast/UX if it misses or errors.
  let coded: ResolvedConcept | null = null;
  try {
    coded = await resolveConcept(trimmed, "ICD10CM", {
      resourceType: "radiology_order",
      resourceId: data.id,
      mrn,
      resolver: "radiology-order-panel",
    });
    if (coded && data.id) {
      await supabase
        .from("radiology_orders")
        .update({
          indication_icd10_code: coded.code,
          indication_icd10_display: coded.display,
          indication_icd10_confidence: coded.confidence,
        })
        .eq("id", data.id);
    }
  } catch (codeErr) {
    console.warn(
      "[radiology] ICD-10 resolution failed",
      codeErr instanceof Error ? codeErr.message : codeErr,
    );
  }

  // Push a FHIR ServiceRequest to the shared server so the sibling
  // Health Hub Suite imaging pipeline receives the order. Stable id
  // per (mrn, exam) so re-submits idempotently PUT the same resource.
  const svcId = `radsvc-${mrn}-${slugifyExam(chosen.exam)}`;
  const svcReq = {
    resourceType: "ServiceRequest",
    id: svcId,
    meta: { tag: [{ system: "urn:spehr:source", code: "spehr" }] },
    status: "active",
    intent: "order",
    category: [
      {
        coding: [{ system: "http://snomed.info/sct", code: "363679005", display: "Imaging" }],
      },
    ],
    code: {
      coding: [
        {
          system: "http://snomed.info/sct",
          code: chosen.snomed,
          display: chosen.snomedDisplay,
        },
      ],
      text: chosen.exam,
    },
    subject: { reference: `Patient/${mrn}` },
    reasonCode: [
      {
        text: trimmed,
        coding: coded
          ? [
              {
                system: "http://hl7.org/fhir/sid/icd-10-cm",
                code: coded.code,
                display: coded.display,
              },
            ]
          : undefined,
      },
    ],
    authoredOn: new Date().toISOString(),
    requester: { display: opts.clinician },
  };
  try {
    await supabase.functions.invoke("fhir-proxy", {
      body: {
        method: "PUT",
        path: `/ServiceRequest/${svcId}`,
        body: svcReq,
      },
    });
    // Best-effort: also stamp the FHIR id back onto the row.
    if (data.id) {
      await supabase.from("radiology_orders").update({ svcreq_fhir_id: svcId }).eq("id", data.id);
    }
  } catch (pushErr) {
    console.warn(
      "[radiology] FHIR push failed",
      pushErr instanceof Error ? pushErr.message : pushErr,
    );
  }
  return data.id;
}
