/**
 * What order entry needs to know about the patient: allergies, renal function, active alerts, and the orders already
 * on the chart. And the warnings that follow from it for a line in the basket.
 */
import { supabase } from "@/integrations/supabase/client";
import { allergyList, allergySummary } from "@/lib/allergies";
import { checkDrugDisease, checkDrugDiseaseFromValueSets } from "@/lib/contraindications";
import { labLoincAliases } from "@/lib/lab-loinc-map";
import { alertText, itemName, type OrderItem, type OrderWarning } from "@/lib/order-basket";
import { previewMedicationOrder, type FireInput } from "@/lib/safety-alerts-engine";
import { formatDateTime } from "@/lib/format";
import { sameDrug } from "../../supabase/functions/_shared/safety-alerts-matching";

export type ChartOrder = {
  id: string;
  kind: OrderItem["kind"];
  name: string;
  code: string | null;
  status: string;
  at: string;
  resultedAt: string | null;
  by: string;
  dose: string;
  route: string;
  frequency: string;
  duration: string;
  indication: string;
  priority: string;
  specimen: string;
  contrast: boolean | null;
  modality: string;
  snomedDisplay: string;
  verifiedAt: string | null;
  fhirId: string | null;
};

export type Renal = { creatinine: number; egfr: number | null; at: string };
export type ChartAlert = { id: string; text: string };

export type OrderChart = {
  allergies: string;
  hasAllergies: boolean;
  contrastAllergy: string | null;
  conditions: string[];
  renal: Renal | null;
  alerts: ChartAlert[];
  orders: ChartOrder[];
};

/** Finished one way or the other: nothing left to carry out. */
export const isClosed = (status: string) =>
  /^(administered|home medication|reported|resulted|completed|final|cancel|discontinu|denied|void|stopped|entered in error)/i.test(
    status.trim(),
  );
const isCancelled = (status: string) =>
  /^(cancel|discontinu|denied|void|stopped|entered in error)/i.test(status.trim());

/** CKD-EPI 2021 (race-free), mL/min/1.73 m². Adults only. Pure. */
export function egfr(creatinine: number, age: number | null, sex: string | null): number | null {
  const female = /^f/i.test(sex ?? "");
  if (!age || age < 18 || !(creatinine > 0) || !/^[mf]/i.test(sex ?? "")) return null;
  const r = creatinine / (female ? 0.7 : 0.9);
  return Math.round(
    142 *
      Math.min(r, 1) ** (female ? -0.241 : -0.302) *
      Math.max(r, 1) ** -1.2 *
      0.9938 ** age *
      (female ? 1.012 : 1),
  );
}

/** "Creatinine: 1.35 mg/dL [HIGH] ..." -> 1.35. Pure. */
export const creatinineValue = (result: string | null | undefined): number | null => {
  const m = /(\d+(?:\.\d+)?)\s*mg\/dL/i.exec(result ?? "");
  return m ? Number(m[1]) : null;
};

const hoursSince = (iso: string | null) =>
  iso ? (Date.now() - new Date(iso).getTime()) / 3_600_000 : Infinity;

type Row = Record<string, unknown>;
const text = (v: unknown) => (v == null ? "" : String(v));

export function chartOrder(kind: ChartOrder["kind"], r: Row): ChartOrder {
  const base = {
    id: text(r.id),
    kind,
    status: text(r.status),
    at: text(r.ordered_at ?? r.created_at),
    dose: text(r.dose),
    route: text(r.route),
    frequency: text(r.frequency),
    duration: text(r.duration),
    indication: text(r.indication ?? r.clinical_indication),
    priority: text(r.priority),
    specimen: text(r.specimen),
    contrast: typeof r.contrast === "boolean" ? r.contrast : null,
    modality: text(r.modality),
    snomedDisplay: text(r.snomed_display),
    verifiedAt: r.approved_at ? text(r.approved_at) : null,
    resultedAt:
      r.resulted_at || r.administered_at ? text(r.resulted_at ?? r.administered_at) : null,
    fhirId: r.svcreq_fhir_id ? text(r.svcreq_fhir_id) : null,
  };
  if (kind === "med")
    return {
      ...base,
      name: text(r.medication_name ?? r.drug_name),
      code: r.rxnorm_code ? text(r.rxnorm_code) : null,
      by: text(r.ordering_physician ?? r.ordered_by),
    };
  if (kind === "lab")
    return {
      ...base,
      name: text(r.test_type),
      code: r.loinc_code ? text(r.loinc_code) : null,
      by: text(r.requested_by),
    };
  return {
    ...base,
    name: text(r.exam_type),
    code: r.snomed_code ? text(r.snomed_code) : null,
    by: text(r.requested_by),
  };
}

export async function loadOrderChart(mrn: string): Promise<OrderChart> {
  const [patient, meds, labs, images, alerts] = await Promise.all([
    supabase
      .from("patients")
      .select(
        "age, gender, biological_sex, allergies, environmental_allergies, chief_complaint, diagnosis",
      )
      .eq("mrn", mrn)
      .maybeSingle(),
    // "*": duration, priority and specimen exist only once 20261223110000_order_favorites.sql is applied.
    ...(["medication_orders", "lab_orders", "radiology_orders"] as const).map((t) =>
      supabase
        .from(t)
        .select("*")
        .eq("patient_mrn", mrn)
        .order("created_at", { ascending: false })
        .limit(300),
    ),
    supabase
      .from("clinical_safety_alerts")
      .select("id, family")
      .eq("mrn", mrn)
      .eq("status", "Pending Review"),
  ]);
  for (const r of [patient, meds, labs, images, alerts])
    if (r.error) throw new Error(`The chart could not be read: ${r.error.message}`);
  const p = patient.data as Row | null;
  if (!p) throw new Error(`Patient ${mrn} was not found.`);
  const labRows = (labs.data ?? []) as Row[];
  const source = {
    allergies: text(p.allergies),
    environmental_allergies: text(p.environmental_allergies),
  };
  const list = allergyList(source);
  const cr = labRows
    .filter(
      (l) =>
        (l.loinc_code === "2160-0" || /^creatinine$/i.test(text(l.test_type))) &&
        creatinineValue(text(l.result_value)) !== null,
    )
    .sort((a, b) =>
      text(b.resulted_at ?? b.created_at).localeCompare(text(a.resulted_at ?? a.created_at)),
    )[0];
  const creatinine = cr ? creatinineValue(text(cr.result_value))! : 0;
  const sex = [p.biological_sex, p.gender].map(text).find((s) => /^[mf]/i.test(s)) ?? null;
  return {
    allergies: allergySummary(source),
    hasAllergies: list.length > 0,
    contrastAllergy: list.find((a) => a.type === "Contrast")?.name ?? null,
    conditions: [text(p.chief_complaint), text(p.diagnosis)].filter(Boolean),
    renal: cr
      ? {
          creatinine,
          egfr: egfr(creatinine, p.age == null ? null : Number(p.age), sex),
          at: text(cr.resulted_at ?? cr.created_at),
        }
      : null,
    alerts: ((alerts.data ?? []) as Row[]).map((a) => ({
      id: text(a.id),
      text: alertText(text(a.family)),
    })),
    orders: [
      ...((meds.data ?? []) as Row[]).map((r) => chartOrder("med", r)),
      ...labRows.map((r) => chartOrder("lab", r)),
      ...((images.data ?? []) as Row[]).map((r) => chartOrder("imaging", r)),
    ],
  };
}

const LOW_EGFR = 30;

/** Same drug, but not merely the same salt: sodium chloride is not sodium bicarbonate. */
const duplicateDrug = (a: { code: string; name: string }, b: { code: string; name: string }) =>
  (!!a.code && a.code === b.code) ||
  (sameDrug(a, b) && !/^(sodium|potassium|calcium|magnesium)\b/i.test(a.name.trim()));

/** Duplicates and imaging contrast: what the chart alone says about ordering this now. Pure. */
export function chartWarnings(i: OrderItem, chart: OrderChart | null): OrderWarning[] {
  if (!chart) return [];
  const out: OrderWarning[] = [];
  const name = itemName(i).trim();
  const same = chart.orders.filter((o) => o.kind === i.kind && !isCancelled(o.status));
  const identical = (o: ChartOrder) => o.name.trim().toLowerCase() === name.toLowerCase();
  const open = same.filter((o) => !isClosed(o.status));
  const passive = (id: string, message: string) =>
    out.push({ id, tier: "passive", title: "Possible duplicate", message });

  const active = open.find(identical);
  if (active && i.kind !== "imaging") {
    const rejected = /^reject/i.test(active.status);
    out.push({
      id: "duplicate-active",
      tier: "interruptive",
      blocks: true,
      title: "Already ordered",
      message: rejected
        ? `${name} was rejected by the safety check on ${formatDateTime(active.at)}. Discontinue that order in Active orders before ordering it again.`
        : `${name} already has an active order (${active.status}). Modify or discontinue it in Active orders.`,
    });
    return out;
  }
  if (i.kind === "med") {
    const drug = { code: i.code ?? "", name };
    const match = (o: ChartOrder) =>
      identical(o) || duplicateDrug(drug, { code: o.code ?? "", name: o.name });
    const other = open.find(match);
    const given = same.find((o) => /^administered/i.test(o.status) && match(o));
    if (other) passive("duplicate-drug", `${other.name} ${other.dose} is already on order.`);
    else if (given && hoursSince(given.resultedAt ?? given.at) < 24)
      passive(
        "duplicate-given",
        `${given.name} ${given.dose} was given ${formatDateTime(given.resultedAt ?? given.at)}.`,
      );
    const home = same.find((o) => /^home medication/i.test(o.status) && match(o));
    if (home)
      passive("duplicate-home", `Takes ${home.name} ${home.dose} at home. Avoid giving both.`);
  }
  if (i.kind === "lab") {
    const codes = i.loinc ? labLoincAliases(i.loinc) : [];
    const match = (o: ChartOrder) => identical(o) || (!!o.code && codes.includes(o.code));
    const pending = open.find(match);
    const recent = same.find((o) => isClosed(o.status) && match(o));
    if (pending)
      passive("duplicate-pending", `The same test is already pending (${pending.name}).`);
    else if (recent && hoursSince(recent.resultedAt ?? recent.at) < 6)
      passive("duplicate-recent", `Resulted ${formatDateTime(recent.resultedAt ?? recent.at)}.`);
  }
  if (i.kind === "imaging") {
    const recent = same.find((o) => identical(o) && hoursSince(o.resultedAt ?? o.at) < 24);
    if (active) passive("duplicate-active", `${name} is already ordered and not reported yet.`);
    else if (recent)
      passive(
        "duplicate-recent",
        `${name} was done ${formatDateTime(recent.resultedAt ?? recent.at)}.`,
      );
    if (i.contrast && chart.contrastAllergy)
      out.push({
        id: "contrast-allergy",
        tier: "interruptive",
        title: "Contrast allergy",
        message: `Contrast chosen, and the chart records an allergy to ${chart.contrastAllergy}.`,
      });
    if (i.contrast && chart.renal?.egfr != null && chart.renal.egfr < LOW_EGFR)
      out.push({
        id: "contrast-renal",
        tier: "passive",
        title: "Low kidney function",
        message: `eGFR ${chart.renal.egfr}: weigh the need for contrast.`,
      });
  }
  return out;
}

const ALERT_TITLE: Record<FireInput["kind"], string> = {
  "Drug-Allergy": "Allergy",
  "Drug-Drug": "Interaction",
  "Clinical-Acuity": "Clinical risk",
};

export const alertWarning = (a: FireInput): OrderWarning => ({
  id: `${a.ruleKey}|${(a.drug_b ?? "").toLowerCase()}`,
  tier: "interruptive",
  title: ALERT_TITLE[a.kind],
  message: `${alertText(a.message)}${a.drug_b ? ` (with ${a.drug_b})` : ""}`,
  alert: a,
});

/**
 * The safety check of one drug: the Safety Alerts rules (allergy, interactions, stroke head CT, drug and condition),
 * counting the other drugs in the basket, and the contraindication table. Throws when the rules could not run.
 */
export async function medicationWarnings(
  mrn: string,
  med: { name: string; code?: string },
  others: Array<{ name: string; code?: string }>,
  conditions: string[],
): Promise<OrderWarning[]> {
  const [alerts, fromSets] = await Promise.all([
    previewMedicationOrder({ mrn, name: med.name, code: med.code, alsoOrdered: others }),
    checkDrugDiseaseFromValueSets(med.name, conditions),
  ]);
  // A set that names the drug but none of these conditions ("NSAIDs", a list of drugs) never silences the table.
  const hits = fromSets.hits.length > 0 ? fromSets.hits : checkDrugDisease(med.name, conditions);
  return [
    ...alerts.map(alertWarning),
    ...hits.map((h, n): OrderWarning => ({
      id: `condition-${n}-${h.matched_condition.toLowerCase()}`,
      tier: h.rule.severity === "CONTRAINDICATION" ? "interruptive" : "passive",
      title: h.rule.severity === "CONTRAINDICATION" ? "Contraindicated" : "Caution",
      message: `${h.matched_condition}: ${h.rule.rationale}`,
    })),
  ];
}
