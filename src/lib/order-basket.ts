/**
 * The order basket: what a clinician has picked but not signed. Items and their defaults, what stops a line from being
 * signed, and "Sign all", which places every line through order-placement.ts and reports what the database did with
 * each. The drafts themselves live in src/components/orders/basket-store.ts.
 */
import { deriveContrastFromText } from "@/lib/billing-pricing";
import { drugDefaults } from "@/lib/drug-defaults";
import { imagingCodesLine } from "@/lib/imaging-codes";
import {
  imagingExamFor,
  placeImagingOrder,
  placeLabOrder,
  placeMedicationOrder,
  type ImagingExam,
  type OrderPatient,
  type Placed,
} from "@/lib/order-placement";
import { drugNameOf } from "@/lib/order-set-lines";
import type { FireInput } from "@/lib/safety-alerts-engine";
import { supabase } from "@/integrations/supabase/client";
import type { OrderSetItem } from "../../supabase/functions/_shared/value-set-uses";

export const PRIORITIES = ["Routine", "Urgent", "STAT"] as const;
export type Priority = (typeof PRIORITIES)[number];

export type MedItem = {
  kind: "med";
  name: string;
  /** RxNorm, when the drug was picked from a coded list. */
  code?: string;
  codingSource?: string;
  dose: string;
  route: string;
  frequency: string;
  /** Empty: until discontinued. */
  duration: string;
  indication: string;
};
export type LabItem = {
  kind: "lab";
  name: string;
  loinc?: string;
  codingSource?: string;
  source?: string;
  priority: Priority;
  specimen: string;
};
export type ImagingItem = {
  kind: "imaging";
  exam: ImagingExam;
  priority: Priority;
  /** Null: not stated, or not a study that takes contrast. */
  contrast: boolean | null;
  indication: string;
};
export type OrderItem = MedItem | LabItem | ImagingItem;

export type WarningTier = "interruptive" | "passive";
export type OrderWarning = {
  id: string;
  /** Interruptive: a typed reason is needed to sign. Passive: shown, never in the way. */
  tier: WarningTier;
  title: string;
  message: string;
  /** Set when the safety engine raised it: recorded as an override of the order itself. */
  alert?: FireInput;
  /** Nothing can be typed to get past this one (the database would refuse the order). */
  blocks?: boolean;
};

export type BasketLine = {
  id: string;
  item: OrderItem;
  /** The panel or order set it came from. */
  group?: string;
  /** An instruction that came with it ("once haemorrhage is excluded"). */
  note?: string;
  /** The caller's own reference, given back when the line is signed. */
  ref?: string;
  check: "checking" | "checked" | "failed";
  /** What the safety check found. Duplicates are worked out from the chart when shown. */
  safety: OrderWarning[];
  /** A reason covers only the warnings that were on screen when it was typed. */
  override?: { reason: string; ids: string[] };
  /** Why the last attempt to sign it failed. */
  error?: string;
};

export const itemName = (i: OrderItem): string => (i.kind === "imaging" ? i.exam.exam : i.name);

/** The same order twice in a basket is one line. */
export const itemKey = (i: OrderItem): string => `${i.kind}|${itemName(i).trim().toLowerCase()}`;

/** A favourite is the whole order, so two doses of a drug are two favourites. */
export const favoriteKey = (i: OrderItem): string =>
  i.kind === "med"
    ? [itemKey(i), i.dose, i.route, i.frequency].join("|").toLowerCase()
    : i.kind === "imaging"
      ? `${itemKey(i)}|${i.contrast}`
      : itemKey(i);

/** "500 mg · PO · TID · for 7 days" */
export function itemDetail(i: OrderItem): string {
  if (i.kind === "med")
    return [i.dose, i.route, i.frequency, i.duration && `for ${i.duration}`, i.indication]
      .filter(Boolean)
      .join(" · ");
  if (i.kind === "lab")
    return [i.priority, i.specimen, i.loinc && `LOINC ${i.loinc}`].filter(Boolean).join(" · ");
  return [i.priority, imagingCodes(i), i.indication].filter(Boolean).join(" · ");
}

/** "SNOMED 169071000 · CPT 74177 · With contrast" */
export const imagingCodes = (i: ImagingItem): string =>
  imagingCodesLine({
    snomed_code: i.exam.snomed,
    exam_type: i.exam.exam,
    modality: i.exam.modality,
    contrast: i.contrast,
  });

export const takesContrast = (e: ImagingExam) => e.modality === "CT" || e.modality === "MRI";

export const SPECIMENS = [
  "Serum",
  "Whole blood (EDTA)",
  "Plasma (citrate)",
  "Arterial blood",
  "Blood culture bottles",
  "Urine",
  "CSF",
  "Stool",
  "Sputum",
  "Swab",
];

/** The usual specimen of a test by its name. A starting point the orderer can change. Pure. */
export function defaultSpecimen(name: string): string {
  const n = name.toLowerCase();
  if (/blood culture/.test(n)) return "Blood culture bottles";
  if (/arterial|\babg\b/.test(n)) return "Arterial blood";
  if (/urin/.test(n)) return "Urine";
  if (/cerebral spinal|csf/.test(n)) return "CSF";
  if (/stool/.test(n)) return "Stool";
  if (/sputum/.test(n)) return "Sputum";
  if (/swab|nasopharyn|throat/.test(n)) return "Swab";
  if (/\binr\b|prothrombin|\ba?ptt\b|thromboplastin|fibrin|d-dimer|coagulation/.test(n))
    return "Plasma (citrate)";
  if (
    /serum or plasma/.test(n) === false &&
    /\bcbc\b|blood count|\bwbc\b|\brbc\b|leukocyte|erythrocyte|h[ae]?emoglobin|h[ae]?ematocrit|platelet|neutrophil|a1c/.test(
      n,
    )
  )
    return "Whole blood (EDTA)";
  return "Serum";
}

export function priorityOf(raw: string | null | undefined): Priority {
  const p = (raw ?? "").trim().toLowerCase();
  if (p === "stat" || p === "immediate") return "STAT";
  return p === "urgent" || p === "asap" ? "Urgent" : "Routine";
}

const FREQUENCY_WORDS: Record<string, string> = {
  once: "Once",
  daily: "Daily",
  nightly: "QHS",
  "twice daily": "BID",
  "every 12 h": "Q12H",
  "every 8 h": "Q8H",
  "every 6 h": "Q6H",
  continuous: "Continuous",
};

export function medItem(
  name: string,
  over: Partial<Omit<MedItem, "kind" | "name">> = {},
  /** Used where the hospital has no usual dose for the drug. */
  fallback: { dose?: string | null; route?: string | null; frequency?: string | null } = {},
): MedItem {
  const d = drugDefaults(name);
  const known = !!d.dose;
  return {
    kind: "med",
    name,
    dose: known ? d.dose : (fallback.dose ?? ""),
    route: known ? d.route : fallback.route || d.route,
    frequency: known ? d.frequency : fallback.frequency || d.frequency,
    duration: "",
    indication: "",
    ...over,
  };
}

export const labItem = (
  name: string,
  over: Partial<Omit<LabItem, "kind" | "name">> = {},
): LabItem => ({
  kind: "lab",
  name,
  priority: "Routine",
  specimen: defaultSpecimen(name),
  ...over,
});

/** Contrast starts as "without" for CT and MRI unless the order says otherwise ("pulmonary angiogram"). */
export const imagingItem = (
  exam: ImagingExam,
  over: Partial<Omit<ImagingItem, "kind" | "exam">> = {},
  text = "",
): ImagingItem => ({
  kind: "imaging",
  exam,
  priority: "Routine",
  contrast: takesContrast(exam) ? (deriveContrastFromText(text) ?? /angiogra/i.test(text)) : null,
  indication: "",
  ...over,
});

/** One coded line of an order set as an order; null for a care task or an exam this hospital does not offer. */
export function itemFromOrderSet(o: OrderSetItem): { item: OrderItem; note?: string } | null {
  if (o.kind === "nursing") return null;
  if (o.kind === "lab")
    return {
      item: labItem(o.display, {
        loinc: o.code,
        codingSource: "order-set",
        priority: priorityOf(o.priority),
      }),
    };
  if (o.kind === "imaging") {
    const exam = imagingExamFor(o.code, o.display);
    return exam
      ? {
          item: imagingItem(exam, { priority: priorityOf(o.priority) }, o.display),
        }
      : null;
  }
  const name = drugNameOf(o);
  const freq = o.frequency?.trim();
  return {
    item: medItem(name, {
      code: o.code,
      codingSource: "order-set",
      ...(o.dose ? { dose: o.dose } : {}),
      ...(o.route ? { route: o.route } : {}),
      ...(freq ? { frequency: FREQUENCY_WORDS[freq.toLowerCase()] ?? freq } : {}),
    }),
    note: name === o.display.trim() ? undefined : o.display.trim().slice(name.length).trim(),
  };
}

/** A reason in words: "ok" and "." say nothing. The database asks the same of an override (alert_override_counts). */
export const isReason = (text: string | null | undefined): boolean =>
  (text ?? "").replace(/[^\p{L}]/gu, "").length >= 5;

/** What is wrong with a typed dose, or null: "500" could be mg or mcg, ".5 mg" and "5.0 mg" are read tenfold. Pure. */
export function doseProblem(dose: string): string | null {
  const d = dose.trim();
  if (!d) return "Dose is missing";
  if (/^[\d.,\s/-]+$/.test(d)) return "Dose needs a unit";
  if (/(^|[^\d])[.,]\d/.test(d)) return "Write the dose with a zero before the point (0.5, not .5)";
  if (/\d\.0+(?!\d)/.test(d)) return "Write the dose without a zero after the point (5, not 5.0)";
  if (/^0+([.,]0+)?\s*[a-z%]/i.test(d)) return "Dose is zero";
  return /\d\s*(u|iu)\b/i.test(d) ? "Write units in full, not U" : null;
}

/** The interruptive warnings a typed reason does not cover yet. */
export function unanswered(line: BasketLine, warnings: OrderWarning[]): OrderWarning[] {
  const covered = isReason(line.override?.reason) ? line.override!.ids : [];
  return warnings.filter((w) => w.tier === "interruptive" && !w.blocks && !covered.includes(w.id));
}

/** Everything that keeps this line from being signed, in words. Empty: ready. Pure. */
export function lineProblems(line: BasketLine, warnings: OrderWarning[]): string[] {
  const i = line.item;
  const out = warnings.filter((w) => w.blocks).map((w) => w.message);
  if (i.kind === "med") {
    const dose = doseProblem(i.dose);
    if (dose) out.push(dose);
    if (!i.route.trim()) out.push("Route is missing");
    if (!i.frequency.trim()) out.push("Frequency is missing");
  }
  if (i.kind === "imaging" && !i.indication.trim()) out.push("Clinical indication is missing");
  if (line.check === "checking") out.push("Safety check still running");
  if (unanswered(line, warnings).length > 0) out.push("Override reason is missing");
  return out;
}

export type Outcome = "placed" | "held" | "rejected" | "failed";
export type SignResult = {
  lineId: string;
  ref?: string;
  name: string;
  detail: string;
  outcome: Outcome;
  message: string;
  orderId?: string;
};

/** What the status the database gave the order means to the person who signed it. Pure. */
export function outcomeOf(status: string): { outcome: Outcome; message: string } {
  const s = status.trim().toUpperCase();
  if (s === "HELD_SAFETY_REVIEW")
    return {
      outcome: "held",
      message: "Held for safety review. It will not be given until cleared.",
    };
  if (s.startsWith("REJECTED"))
    return { outcome: "rejected", message: "Rejected by the safety check. It will not be given." };
  return { outcome: "placed", message: "" };
}

/** An alert's own words, without its icon, value sets and markers. */
export const alertText = (family: string | null | undefined): string =>
  (family ?? "")
    .split(" · Value Sets")[0]
    .replace(/^[^\p{L}\d]+/u, "")
    .trim();

/** Why the safety gate stopped this order, from the alert it raised. */
async function gateReason(orderId: string): Promise<string> {
  const { data } = await supabase
    .from("clinical_safety_alerts")
    .select("family")
    .eq("medication_order_id", orderId)
    .limit(1);
  const why = alertText(data?.[0]?.family);
  return why && `${why}.`;
}

export type SignOptions = {
  clinician: string;
  /** The status medications start in: "Ordered" from the chart, straight to the pharmacist from the board. */
  medStatus: "Ordered" | "PENDING_VERIFICATION";
  warningsOf: (line: BasketLine) => OrderWarning[];
  onResult?: (r: SignResult) => void;
};

async function placeLine(line: BasketLine, p: OrderPatient, o: SignOptions): Promise<Placed> {
  const i = line.item;
  const warnings = o.warningsOf(line);
  // The orderer saw the duplicate in the basket and signed anyway. One that appeared since is not accepted for them.
  // Nor does a home medication, or the same drug elsewhere in the basket, count as having seen it.
  const onDuplicate = () =>
    warnings.some((w) => /^duplicate-(active|drug|given|pending|recent|ongoing)$/.test(w.id));
  if (i.kind === "lab") return placeLabOrder(p, i, o.clinician, onDuplicate);
  if (i.kind === "imaging")
    return placeImagingOrder(p, i.exam, { ...i, clinician: o.clinician, onDuplicate });
  return placeMedicationOrder(
    p,
    { ...i, codeDisplay: i.name },
    {
      clinician: o.clinician,
      status: o.medStatus,
      orderedBy: o.medStatus === "Ordered" ? "Human" : o.clinician,
      alerts: warnings.flatMap((w) => (w.alert ? [w.alert] : [])),
      overrideReason: line.override?.reason,
      onDuplicate,
    },
  );
}

/** Interruptive warnings that are not the safety engine's own have no alert row: the override goes on record here. */
async function recordOverrides(line: BasketLine, p: OrderPatient, o: SignOptions): Promise<string> {
  const own = o.warningsOf(line).filter((w) => w.tier === "interruptive" && !w.alert);
  if (own.length === 0) return "";
  const { error } = await supabase.from("cds_overrides").insert(
    own.map((w) => ({
      mrn: p.mrn,
      alert_type: w.title,
      severity: "high",
      drug_name: itemName(line.item),
      condition_name: w.message,
      reason: line.override?.reason.trim() ?? "",
      physician_name: o.clinician,
      decision: "Overridden",
      patient_name: p.name,
      facility_name: p.facility,
    })),
  );
  return error ? "The override reason could not be recorded." : "";
}

async function signLine(line: BasketLine, p: OrderPatient, o: SignOptions): Promise<SignResult> {
  const base = {
    lineId: line.id,
    ref: line.ref,
    name: itemName(line.item),
    detail: itemDetail(line.item),
  };
  try {
    const placed = await placeLine(line, p, o);
    if (!placed)
      return {
        ...base,
        outcome: "failed",
        message:
          "Not ordered: the same order was placed for this patient a moment ago. Check Active orders.",
      };
    const { outcome, message } = outcomeOf(placed.status);
    const notes = [message];
    if (outcome === "held" || outcome === "rejected")
      notes.unshift(await gateReason(placed.id).catch(() => ""));
    if (!placed.detailsSaved)
      notes.push(
        line.item.kind === "med"
          ? "Duration and indication could not be stored with the order."
          : "Priority and specimen could not be stored with the order: tell the department.",
      );
    notes.push(await recordOverrides(line, p, o));
    return { ...base, outcome, message: notes.filter(Boolean).join(" "), orderId: placed.id };
  } catch (e) {
    const message = (e as { message?: string })?.message || "The order could not be placed.";
    return { ...base, outcome: "failed", message };
  }
}

/**
 * Sign every line. Refuses, placing nothing, while any line has a problem; after that one line's failure never stops
 * the others. Labs, imaging and medications go in parallel; medications one after another, as each is checked against
 * the ones before it.
 */
export async function signAll(
  lines: BasketLine[],
  p: OrderPatient,
  o: SignOptions,
): Promise<SignResult[]> {
  const open = lines.filter((l) => lineProblems(l, o.warningsOf(l)).length > 0);
  if (open.length > 0)
    throw new Error(
      `Nothing was signed. ${itemName(open[0].item)}: ${lineProblems(open[0], o.warningsOf(open[0]))[0]}`,
    );
  const results = new Map<string, SignResult>();
  await Promise.all(
    (["lab", "imaging", "med"] as const).map(async (kind) => {
      for (const line of lines.filter((l) => l.item.kind === kind)) {
        const r = await signLine(line, p, o);
        results.set(line.id, r);
        o.onResult?.(r);
      }
    }),
  );
  return lines.map((l) => results.get(l.id)!);
}
