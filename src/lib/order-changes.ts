/**
 * Discontinue or modify an order that is not finished. Always with a reason, always guarded on the status the clinician
 * saw: if the pharmacy, the lab or automation moved the order on meanwhile, nothing changes and they are told.
 */
import { supabase } from "@/integrations/supabase/client";
import { doseProblem } from "@/lib/order-basket";
import {
  imagingServiceRequest,
  isMissingColumn,
  pushImagingRequest,
  type OrderPatient,
} from "@/lib/order-placement";
import { isClosed, isOngoing, type ChartOrder } from "@/lib/order-chart";

const TABLE = {
  med: "medication_orders",
  lab: "lab_orders",
  imaging: "radiology_orders",
} as const;

export const canDiscontinue = (o: ChartOrder) => !isClosed(o.status) || isOngoing(o);

/** Only before the pharmacy or the department has acted on it; after that, discontinue and order again. */
export const canModify = (o: ChartOrder) =>
  /^(ordered|pending|approved|held_safety_review)/i.test(o.status.trim());

export type OrderEdit = Partial<{
  dose: string;
  route: string;
  frequency: string;
  duration: string;
  indication: string;
  priority: string;
  specimen: string;
  contrast: boolean | null;
}>;

/** The fields a kind of order can have changed. The drug, test or exam itself is another order. */
export const EDITABLE: Record<ChartOrder["kind"], ReadonlyArray<keyof OrderEdit>> = {
  med: ["dose", "route", "frequency", "duration", "indication"],
  lab: ["priority", "specimen"],
  imaging: ["priority", "contrast", "indication"],
};
/** Columns that exist only once 20261223110000_order_favorites.sql is applied. */
const NEW_COLUMNS: Record<ChartOrder["kind"], ReadonlyArray<string>> = {
  med: ["duration", "indication"],
  lab: ["priority", "specimen"],
  imaging: ["priority"],
};

const shown = (v: unknown) =>
  v === true ? "with" : v === false ? "without" : v ? String(v) : "not stated";

/** What really changes, as "dose 5 mg -> 10 mg". Pure. */
export function changesOf(o: ChartOrder, edit: OrderEdit): { fields: OrderEdit; summary: string } {
  const changed = EDITABLE[o.kind].filter((k) => k in edit && (edit[k] ?? null) !== o[k]);
  return {
    fields: Object.fromEntries(changed.map((k) => [k, edit[k]])) as OrderEdit,
    summary: changed.map((k) => `${k} ${shown(o[k])} -> ${shown(edit[k])}`).join(", "),
  };
}

async function audit(
  o: ChartOrder,
  p: OrderPatient,
  clinician: string,
  what: "Discontinued" | "Modified",
  reason: string,
): Promise<string | null> {
  const { error } = await supabase.from("cds_overrides").insert({
    mrn: p.mrn,
    alert_type: `Order ${what.toLowerCase()}`,
    severity: "info",
    drug_name: o.name,
    reason,
    physician_name: clinician,
    decision: what,
    patient_name: p.name,
    facility_name: p.facility,
  });
  return error ? `${what}, but the reason could not be recorded: ${error.message}` : null;
}

/** Update the order only if it still has the status the clinician saw. Returns its status afterwards. */
async function updateIfUnchanged(o: ChartOrder, row: Record<string, unknown>): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one update for three distinct generated row types
  const { data, error } = await (supabase.from(TABLE[o.kind]) as any)
    .update({ ...row, updated_at: new Date().toISOString() })
    .eq("id", o.id)
    .eq("status", o.status)
    .select("status");
  if (error) throw error;
  if (!data?.length)
    throw new Error(`${o.name} has moved on since this list was loaded. Nothing was changed.`);
  return data[0].status ?? "";
}

/** Returns a warning to show, or null when everything was recorded. */
export async function discontinueOrder(
  o: ChartOrder,
  p: OrderPatient,
  clinician: string,
  reason: string,
): Promise<string | null> {
  const why = reason.trim();
  if (!why) throw new Error("A reason is required to discontinue an order.");
  if (!canDiscontinue(o)) throw new Error(`${o.name} is ${o.status}: there is nothing to stop.`);
  // "Cancelled" is the word the automation, the queues, billing and FHIR already leave alone.
  // A drug already given stays "Administered" (it was); only its later doses stop.
  if (isOngoing(o))
    try {
      await updateIfUnchanged(o, { stopped_at: new Date().toISOString(), stopped_by: clinician });
    } catch (e) {
      if (isMissingColumn(e as { code?: string }))
        throw new Error("This database cannot stop an order after its first dose yet.");
      throw e;
    }
  else await updateIfUnchanged(o, { status: "Cancelled" });
  if (o.kind === "med") {
    // An alert left pending would still be decided later, and could order a substitute for the stopped drug.
    const { error } = await supabase
      .from("clinical_safety_alerts")
      .update({
        status: "Rejected",
        decided_by: clinician,
        decided_at: new Date().toISOString(),
        rationale: `Order discontinued: ${why}`,
      })
      .eq("medication_order_id", o.id)
      .eq("status", "Pending Review");
    if (error) console.warn("[orders] alert of a discontinued order not closed", error.message);
  }
  if (o.kind === "imaging" && o.fhirId)
    void pushImagingRequest(
      imagingServiceRequest({
        mrn: p.mrn,
        exam: o.name,
        snomed: o.code,
        snomedDisplay: o.snomedDisplay || null,
        indication: o.indication,
        priority: o.priority,
        requester: clinician,
        status: "revoked",
      }),
    ).catch((e) => console.warn("[radiology] cancel not sent to the imaging centre", e));
  return audit(o, p, clinician, "Discontinued", why);
}

export async function modifyOrder(
  o: ChartOrder,
  p: OrderPatient,
  clinician: string,
  edit: OrderEdit,
  reason: string,
): Promise<string | null> {
  const why = reason.trim();
  if (!why) throw new Error("A reason is required to modify an order.");
  if (!canModify(o))
    throw new Error(`${o.name} is ${o.status}: discontinue it and order again instead.`);
  const { fields, summary } = changesOf(o, edit);
  if (!summary) throw new Error("Nothing was changed.");
  if (
    o.kind === "med" &&
    [fields.dose, fields.route, fields.frequency].some((v) => v?.trim() === "")
  )
    throw new Error("Dose, route and frequency cannot be empty.");
  const dose = o.kind === "med" && fields.dose !== undefined ? doseProblem(fields.dose) : null;
  if (dose) throw new Error(dose);
  const { indication, ...rest } = fields;
  const row: Record<string, unknown> = {
    ...rest,
    ...(indication === undefined
      ? {}
      : { [o.kind === "imaging" ? "clinical_indication" : "indication"]: indication }),
    // A changed medication is verified again. A held one stays held.
    ...(o.kind === "med" && !/^held/i.test(o.status)
      ? { status: "PENDING_VERIFICATION", approved_at: null, verified_by: null }
      : {}),
  };
  try {
    await updateIfUnchanged(o, row);
  } catch (e) {
    if (isMissingColumn(e as { code?: string }))
      throw new Error(
        `This database cannot store ${NEW_COLUMNS[o.kind].join(" or ")} yet. Nothing was changed.`,
      );
    throw e;
  }
  return audit(o, p, clinician, "Modified", `${why} (${summary})`);
}
