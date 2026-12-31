import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getAutomationEnabled, useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { ensureNlpRulesHydrated } from "@/lib/safety-conflicts";
import { readFailed, readFailureReason } from "@/lib/read-error";
import { bedLabel, chooseBed, isFree, type BedOption } from "@/lib/requested-bed";
import { intakeFromPatientRow, intakeToSoap, loadIntakeFor, saveIntake } from "@/lib/intake-record";
import { sampleForSex } from "@/lib/sex-specific-labs";
import { routeDepartment } from "@/lib/chief-complaints";
import { templateForPresentation, findLabTemplateByName } from "@/lib/auto-doc-catalog";
import { attendingFor } from "@/lib/medical-staff";
import { lookupLabLoinc } from "@/lib/lab-loinc-map";
import { runAutoDoc } from "@/lib/auto-doc.functions";
import { autoCodeMedication } from "@/lib/auto-code";
import { HOME_MEDICATION_STATUS, runMedicationOrderRules } from "@/lib/safety-alerts-engine";
import { resolveConcept } from "@/lib/terminology-resolver";
import { LAB_CATALOG } from "@/constants/clinical-catalog";
import { mockLabValue, seededHash } from "@/lib/fallback-labs";

/* ------------------------------------------------------------------ */
/* Admission Randomizer — Staged Cascade                              */
/* ------------------------------------------------------------------ */
/* Whenever a patient is admitted (auto OR manual), schedule:         */
/*   • 3 medications — first inserted at T+20s, then 15s gap each.    */
/*     Each med cycles: ORDERED → PENDING_VERIFICATION → DISPENSED    */
/*     → ADMINISTERED with 3s between each transition.                */
/*   • 2 lab tests — first at T+20s, then 15s gap. Each cycles:       */
/*     ORDERED → PROCESSING → RESULTED (3s between transitions).      */
/* The Pharmacy and Lab boards show the live transitions in their    */
/* pending queues; everything is keyed off the patient's MRN.         */
/* ------------------------------------------------------------------ */

interface NewPatient {
  id: string;
  mrn: string | null;
  first_name: string | null;
  last_name: string | null;
  name: string | null;
  facility_name: string | null;
  chief_complaint: string | null;
  age?: number | null;
  gender?: string | null;
  dob?: string | null;
}

interface InsertedOrder {
  id: string;
  status: string | null;
  ordered_by?: string | null;
  patient_mrn?: string | null;
  mrn?: string | null;
  test_type?: string | null;
  medication_name?: string | null;
  drug_name?: string | null;
  rxnorm_code?: string | null;
  rxnorm_display?: string | null;
}

// Auto Doc staged admission cascade — matches the legacy timeline:
//   • meds inserted at T+20s, T+35s, T+50s
//   • labs inserted at T+20s, T+35s
//   • each row transitions through its statuses with a 3s gap.
const MED_FIRST_ORDER_DELAY_MS = 20_000;
const MED_ORDER_GAP_MS = 15_000;
const LAB_FIRST_ORDER_DELAY_MS = 20_000;
const LAB_ORDER_GAP_MS = 15_000;
const TRANSITION_GAP_MS = 3_000;

/* ------------------------------------------------------------------ */
/* Lab specimen / methodology / interpretation reference data.        */
/* Used to render an elaborative, hospital-grade report narrative     */
/* on every cascade-released lab result so the chart, lab board and   */
/* FHIR Observation exports all show the same rich clinical context.  */
/* ------------------------------------------------------------------ */
const LAB_PROFILE: Record<
  string,
  { specimen: string; method: string; tat: string; loinc?: string }
> = {
  WBC: {
    specimen: "Whole Blood, EDTA (lavender top)",
    method: "Automated impedance / flow cytometry (CBC analyzer)",
    tat: "≤ 45 min",
    loinc: "6690-2",
  },
  Hemoglobin: {
    specimen: "Whole Blood, EDTA",
    method: "Spectrophotometry (cyanmethemoglobin)",
    tat: "≤ 45 min",
    loinc: "718-7",
  },
  Platelets: {
    specimen: "Whole Blood, EDTA",
    method: "Impedance count, smear confirmation if flagged",
    tat: "≤ 45 min",
    loinc: "777-3",
  },
  Glucose: {
    specimen: "Serum / Plasma (gold top SST)",
    method: "Hexokinase enzymatic assay",
    tat: "≤ 30 min",
    loinc: "2345-7",
  },
  Creatinine: {
    specimen: "Serum (gold top SST)",
    method: "Jaffe kinetic / enzymatic IDMS-traceable",
    tat: "≤ 60 min",
    loinc: "2160-0",
  },
  Sodium: {
    specimen: "Serum / Plasma",
    method: "Indirect ion-selective electrode (ISE)",
    tat: "≤ 30 min",
    loinc: "2951-2",
  },
  Potassium: {
    specimen: "Serum / Plasma",
    method: "Indirect ion-selective electrode (ISE)",
    tat: "≤ 30 min",
    loinc: "2823-3",
  },
  "Troponin I": {
    specimen: "Serum / Plasma (lithium heparin)",
    method: "High-sensitivity chemiluminescent immunoassay",
    tat: "≤ 60 min",
    loinc: "10839-9",
  },
  "Creatine Kinase": {
    specimen: "Serum",
    method: "NAC-activated enzymatic UV",
    tat: "≤ 60 min",
    loinc: "2157-6",
  },
  "PT/INR": {
    specimen: "Citrated Plasma (blue top, 3.2%)",
    method: "Optical clot detection, ISI-corrected",
    tat: "≤ 60 min",
    loinc: "6301-6",
  },
  Lactate: {
    specimen: "Arterial / Venous whole blood, fluoride",
    method: "Enzymatic amperometric (lactate oxidase)",
    tat: "≤ 20 min STAT",
    loinc: "2524-7",
  },
  Fibrinogen: {
    specimen: "Citrated Plasma (blue top)",
    method: "Clauss clotting method",
    tat: "≤ 90 min",
    loinc: "3255-7",
  },
  "Lactate Dehydrogenase": {
    specimen: "Serum (avoid hemolysis)",
    method: "Lactate-to-pyruvate UV kinetic",
    tat: "≤ 90 min",
    loinc: "14804-9",
  },
};

const DEFAULT_LAB_PROFILE = {
  specimen: "Per laboratory collection protocol",
  method: "Standard reference laboratory methodology",
  tat: "Per facility TAT",
};

function interpretLab(
  name: string,
  value: number,
  ref: string,
  flag: "L" | "H" | "N" | "C",
): string {
  const trend =
    flag === "C"
      ? "Critical value — provider notified per facility critical-value policy. Immediate clinical correlation required."
      : flag === "H"
        ? `Result is ABOVE the reference interval (${ref}); clinical correlation recommended.`
        : flag === "L"
          ? `Result is BELOW the reference interval (${ref}); clinical correlation recommended.`
          : `Result is within the reference interval (${ref}); no acute action indicated by this analyte alone.`;
  // Light-weight, lab-specific commentary so the narrative reads like a
  // real hospital report instead of a single numeric line.
  const commentary: Record<string, string> = {
    WBC:
      flag === "H"
        ? "Leukocytosis — consider infectious / inflammatory / stress response."
        : flag === "L"
          ? "Leukopenia — consider marrow suppression, viral process, sepsis."
          : "",
    Hemoglobin:
      flag === "L"
        ? "Anemia — evaluate iron studies, reticulocyte count and occult blood loss."
        : flag === "H"
          ? "Polycythemia — consider dehydration vs primary erythrocytosis."
          : "",
    Platelets:
      flag === "L"
        ? "Thrombocytopenia — review medication list and consider peripheral smear."
        : flag === "H"
          ? "Thrombocytosis — reactive vs essential thrombocythemia."
          : "",
    Glucose:
      flag === "H"
        ? "Hyperglycemia — correlate with A1c and clinical hydration status."
        : flag === "L"
          ? "Hypoglycemia — repeat fingerstick and treat per hypoglycemia protocol."
          : "",
    Creatinine:
      flag === "H"
        ? "Reduced glomerular filtration — calculate eGFR and review nephrotoxic agents."
        : "",
    "Troponin I":
      flag === "H" || flag === "C"
        ? "Elevated cardiac troponin — repeat in 3 hours, obtain ECG and cardiology consult."
        : "",
    Lactate:
      flag === "H" || flag === "C"
        ? "Elevated lactate — assess tissue perfusion and initiate sepsis bundle if clinically indicated."
        : "",
    Potassium:
      flag === "H"
        ? "Hyperkalemia — obtain ECG, recheck specimen for hemolysis."
        : flag === "L"
          ? "Hypokalemia — replete IV/PO per protocol, monitor cardiac rhythm."
          : "",
    Sodium:
      flag === "H"
        ? "Hypernatremia — assess free water deficit."
        : flag === "L"
          ? "Hyponatremia — assess volume status and serum osmolality."
          : "",
    "PT/INR":
      flag === "H"
        ? "Prolonged INR — review anticoagulation, hepatic function and vitamin K status."
        : "",
  };
  const note = commentary[name] ?? "";
  return note ? `${trend} ${note}` : trend;
}

function buildLabReport(
  name: string,
  value: number,
  unit: string,
  ref: string,
  flag: "L" | "H" | "N" | "C",
  collectedIso: string,
  reportedIso: string,
): string {
  const profile = LAB_PROFILE[name] ?? DEFAULT_LAB_PROFILE;
  const flagWord =
    flag === "C" ? "CRITICAL" : flag === "H" ? "HIGH" : flag === "L" ? "LOW" : "NORMAL";
  const interp = interpretLab(name, value, ref, flag);
  const tFmt = (iso: string) => {
    try {
      return new Date(iso).toLocaleString(undefined, { hour12: false });
    } catch {
      return iso;
    }
  };
  return [
    `${name}: ${value} ${unit} [${flagWord}]  (Reference ${ref} ${unit})`,
    `Specimen: ${profile.specimen}`,
    `Method: ${profile.method}`,
    `LOINC: ${profile.loinc ?? "—"}  •  TAT: ${profile.tat}`,
    `Collected: ${tFmt(collectedIso)}  •  Reported: ${tFmt(reportedIso)}`,
    `Interpretation: ${interp}`,
    `Performing lab: SPEHR Central Laboratory  •  Verified by: Auto Doc Pipeline`,
  ].join("\n");
}

/* ------------------------------------------------------------------ */
/* MRN-keyed timer registry — every setTimeout scheduled by the       */
/* cascade is tracked here so the hook's effect cleanup (and per-MRN  */
/* re-seed checks) can cancel anything still pending. Prevents leaks  */
/* and overlapping cascades across tab focus changes.                 */
/* ------------------------------------------------------------------ */
const mrnTimers = new Map<string, Set<ReturnType<typeof setTimeout>>>();

function trackTimer(mrn: string, t: ReturnType<typeof setTimeout>) {
  let set = mrnTimers.get(mrn);
  if (!set) {
    set = new Set();
    mrnTimers.set(mrn, set);
  }
  set.add(t);
}

function untrackTimer(mrn: string, t: ReturnType<typeof setTimeout>) {
  const set = mrnTimers.get(mrn);
  if (!set) return;
  set.delete(t);
  if (set.size === 0) mrnTimers.delete(mrn);
}

function clearAllTimers() {
  for (const set of mrnTimers.values()) {
    for (const t of set) clearTimeout(t);
  }
  mrnTimers.clear();
}

function trackedDelay(mrn: string, ms: number) {
  return new Promise<void>((res) => {
    const t = setTimeout(() => {
      untrackTimer(mrn, t);
      res();
    }, ms);
    trackTimer(mrn, t);
  });
}

/* ------------------------------------------------------------------ */
/* Bed allocation + 1-minute cleaning state machine                    */
/* ------------------------------------------------------------------ */

/** A bed could not be read or reserved: nobody knows whether one is free, so nothing may be said or done about it. */
export class BedCheckError extends Error {}

async function assignBedForPatient(p: NewPatient): Promise<string | null> {
  if (!p.mrn || !p.facility_name) return null;
  // Skip if this patient already has a bed. Somebody in two beds keeps the first and gets no third.
  const { data: held, error: unread } = await supabase
    .from("bed_management")
    .select("id, room_number, bed_letter")
    .eq("current_patient_mrn", p.mrn)
    .order("room_number", { ascending: true })
    .order("bed_letter", { ascending: true })
    .limit(1);
  if (unread) throw new BedCheckError(readFailed("The beds", unread));
  const existing = held?.[0];
  if (existing) {
    const room = `${existing.room_number}-${existing.bed_letter}`;
    await supabase
      .from("patients")
      .update({ room } as any)
      .eq("mrn", p.mrn);
    return room;
  }
  // Try up to 5 Available beds in order; the optimistic guard
  // (.eq("status","Available") + .is("current_patient_mrn", null))
  // ensures only one concurrent admission wins each row. If we lose
  // the race we move on to the next open bed instead of silently
  // double-booking.
  const { data: candidates, error: failed } = await supabase
    .from("bed_management")
    .select("id, room_number, bed_letter")
    .eq("facility_name", p.facility_name)
    .eq("status", "Available")
    .is("current_patient_mrn", null)
    .order("room_number", { ascending: true })
    .order("bed_letter", { ascending: true })
    .limit(5);
  if (failed) throw new BedCheckError(readFailed("The beds", failed));
  for (const open of candidates ?? []) {
    if (!(await claimBed(open.id, p.mrn))) continue; // lost race, try next
    const room = `${open.room_number}-${open.bed_letter}`;
    await supabase
      .from("patients")
      .update({ room } as any)
      .eq("mrn", p.mrn);
    return room;
  }
  // No bed available — DO NOT fabricate an ED/Triage placeholder. Caller
  // is responsible for rejecting the admission and surfacing the
  // "No empty beds available" disclaimer.
  return null;
}

/**
 * Reserve-then-insert bed claim for the manual Admit flow (admitPatient()).
 * Same atomic-guarded UPDATE as assignBedForPatient() above, but exported
 * so it can be called BEFORE the `patients` row is written, so a facility
 * with 0 truly-Available beds never gets an orphaned admitted-with-no-bed
 * patient row in the first place — the reservation either succeeds (and
 * the caller inserts the patient with this room) or fails (and the
 * caller never inserts at all). See release-in-admit-patient for the
 * insert-failure compensating path. Null means that no bed is free; a
 * read that failed throws, because then nobody knows.
 */
export async function claimBedForAdmission(facility: string, mrn: string): Promise<string | null> {
  if (!facility || !mrn) return null;
  const { data: candidates, error } = await supabase
    .from("bed_management")
    .select("id, room_number, bed_letter")
    .eq("facility_name", facility)
    .eq("status", "Available")
    .is("current_patient_mrn", null)
    .order("room_number", { ascending: true })
    .order("bed_letter", { ascending: true })
    .limit(5);
  if (error) throw notAdmitted(error);
  for (const open of candidates ?? []) {
    if (await claimForAdmission(open.id, mrn)) return bedLabel(open); // else: lost race, try next
  }
  return null;
}

const notAdmitted = (error: { message: string }) =>
  new BedCheckError(`${readFailed("The beds", error)} The patient was not admitted.`);

/** claimBed for somebody who is not in the hospital yet. */
const claimForAdmission = (id: string, mrn: string) =>
  claimBed(id, mrn).catch((e: Error) => {
    throw new BedCheckError(`${e.message} The patient was not admitted.`);
  });

/** False when somebody else has the bed. A write that failed throws: it says nothing about the other beds either. */
async function claimBed(id: string, mrn: string): Promise<boolean> {
  const { data: claimed, error } = await supabase
    .from("bed_management")
    .update({
      status: "Occupied",
      current_patient_mrn: mrn,
      status_updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("status", "Available")
    .is("current_patient_mrn", null) // hard guard against double-booking
    .select("id");
  if (error) throw new BedCheckError(`The bed could not be reserved. ${readFailureReason(error)}`);
  return claimed.length > 0;
}

/** Claims the bed somebody asked for, or says why it cannot be had and which beds are free. Never another bed. */
export async function claimRequestedBed(
  facility: string,
  mrn: string,
  requested: string,
): Promise<{ room: string } | { room?: undefined; problem: string; free: string[] }> {
  const read = async () => {
    const { data, error } = await supabase
      .from("bed_management")
      .select("id, room_number, bed_letter, status, current_patient_mrn")
      .eq("facility_name", facility)
      .order("room_number", { ascending: true })
      .order("bed_letter", { ascending: true });
    if (error) throw notAdmitted(error);
    return (data ?? []) as BedOption[];
  };
  const choice = chooseBed(await read(), requested);
  if (!choice.bed) return choice;
  if (await claimForAdmission(choice.bed.id, mrn)) return { room: bedLabel(choice.bed) };
  const free = (await read()).filter(isFree).map(bedLabel);
  return { problem: `${bedLabel(choice.bed)} was taken a moment ago.`, free };
}

/**
 * Release a bed claimed by claimBedForAdmission() when the patient row it
 * was reserved for could not actually be written (rare insert failure
 * after a successful claim). Keeps the bed board from leaking a claimed
 * bed with no corresponding patient.
 */
export async function releaseBedForAdmission(mrn: string): Promise<void> {
  if (!mrn) return;
  await supabase
    .from("bed_management")
    .update({
      status: "Available",
      current_patient_mrn: null,
      status_updated_at: new Date().toISOString(),
    } as any)
    .eq("current_patient_mrn", mrn);
}

async function startBedCleaningCycle(mrn: string) {
  // Find the bed currently holding this MRN and kick off the cleaning cycle.
  const { data: bed } = await supabase
    .from("bed_management")
    .select("id")
    .eq("current_patient_mrn", mrn)
    .maybeSingle();
  if (!bed) return;
  await supabase
    .from("bed_management")
    .update({
      status: "Cleaning",
      current_patient_mrn: null,
      status_updated_at: new Date().toISOString(),
    } as any)
    .eq("id", bed.id);
}

// Per-phase duration for the post-discharge turnover cycle:
// Cleaning → Disinfecting → Making Bed → Available.
//
// NOTE: the TIMED PROGRESSION through these phases used to be driven from
// here (sweepBedCleaningCycles(), on a 30s client-side setInterval), which
// meant it only advanced while a dashboard tab with this hook mounted was
// open. That silently stalled every bed in the building whenever nobody's
// browser was open to it. The progression is now handled server-side by
// pg_cron (public.advance_bed_turnover(), see migration
// advance_bed_turnover_server_side.sql) using this same 45s phase duration,
// so this hook no longer needs to poll it. startBedCleaningCycle() below
// (the discharge → "Cleaning" trigger) is unrelated and stays client-side.
export const BED_PHASE_MS = 45_000;

async function cascadeMed(mrn: string, orderId: string) {
  // Ordered → Pending Verification → Dispensed → Administered (final).
  // The chart only surfaces the order once status === "Administered".
  // Safety-critical: if the Safety Alerts Engine has flipped this order to
  // HELD_SAFETY_REVIEW (or any non-forward state), abort the cascade so an
  // allergy-conflicting med never marches to Administered behind the alert.
  const isHeld = async (): Promise<boolean> => {
    const { data } = await supabase
      .from("medication_orders")
      .select("status")
      .eq("id", orderId)
      .maybeSingle();
    const s = String((data as any)?.status ?? "").toUpperCase();
    return /^(HELD_SAFETY_REVIEW|REJECTED|CANCEL)/.test(s);
  };
  await trackedDelay(mrn, TRANSITION_GAP_MS);
  if (await isHeld()) return;
  const approvedAt = new Date().toISOString();
  // The database records the verifying pharmacist (the facility's, marked "(simulated)") before an order is
  // dispensed, and holds the order itself if a safety rule stops it (medication_safety_gate), on every path.
  await supabase
    .from("medication_orders")
    .update({
      status: "Pending Verification",
      approved_at: approvedAt,
    })
    .eq("id", orderId);
  await trackedDelay(mrn, TRANSITION_GAP_MS);
  if (await isHeld()) return;
  const dispensedAt = new Date().toISOString();
  await supabase
    .from("medication_orders")
    .update({
      status: "Dispensed",
      dispensed_at: dispensedAt,
    } as any)
    .eq("id", orderId);
  await trackedDelay(mrn, TRANSITION_GAP_MS);
  if (await isHeld()) return;
  const administeredAt = new Date().toISOString();
  await supabase
    .from("medication_orders")
    .update({
      status: "Administered",
      administered_at: administeredAt,
    } as any)
    .eq("id", orderId);
}

async function cascadeLab(
  mrn: string,
  orderId: string,
  resultSummary: string,
  labMeta?: {
    name: string;
    unit: string;
    referenceRange: string;
    resultExample: string;
    numericValue?: number;
    flagCode?: "L" | "H" | "N" | "C";
  },
) {
  // Ordered → Processing → Reported (final).
  const collectedAt = new Date().toISOString();
  await supabase
    .from("lab_orders")
    .update({ collected_at: collectedAt } as any)
    .eq("id", orderId);
  await trackedDelay(mrn, TRANSITION_GAP_MS);
  // An order discontinued meanwhile stays as it is and gets no result (keep_cancelled_order skips the update).
  const { data: started } = await supabase
    .from("lab_orders")
    .update({ status: "Processing" })
    .eq("id", orderId)
    .select("id");
  if (!started?.length) return;
  await trackedDelay(mrn, TRANSITION_GAP_MS);
  const resultedAt = new Date().toISOString();
  // Build the elaborative narrative AT report time so timestamps in the
  // body match the actual collected/reported events on the order.
  let elaborate = resultSummary;
  if (labMeta && typeof labMeta.numericValue === "number" && labMeta.flagCode) {
    elaborate = buildLabReport(
      labMeta.name,
      labMeta.numericValue,
      labMeta.unit,
      labMeta.referenceRange,
      labMeta.flagCode,
      collectedAt,
      resultedAt,
    );
  }
  // Structured results_data — array of metric entries. Shape covers every
  // reader currently in the codebase:
  //   • lab-board.tsx reads r.test / r.value / r.unit / r.flag
  //   • fhir-ingest.ts writes { flag, referenceRange } on inbound Observations
  // so we emit all of the above plus the LOINC code for FHIR symmetry.
  // (chart.$mrn.tsx used to read m.name / m.value / m.unit / m.reference /
  // m.flag here too, but it was dead code — unreachable from any UI link,
  // duplicated tasks.tsx/patient.$mrn.tsx's medication-administration flow
  // without its CAS guard, and gated a fake "cryptographic" PIN of "1234" —
  // so it was deleted rather than wired in.)
  let resultsData: Array<Record<string, unknown>> | null = null;
  if (labMeta && typeof labMeta.numericValue === "number" && labMeta.flagCode) {
    const flagWord =
      labMeta.flagCode === "C"
        ? "CRITICAL"
        : labMeta.flagCode === "H"
          ? "HIGH"
          : labMeta.flagCode === "L"
            ? "LOW"
            : "NORMAL";
    const profile = LAB_PROFILE[labMeta.name];
    resultsData = [
      {
        test: labMeta.name,
        name: labMeta.name,
        analyte: labMeta.name,
        value: labMeta.numericValue,
        unit: labMeta.unit,
        flag: flagWord,
        reference: labMeta.referenceRange,
        range: labMeta.referenceRange,
        referenceRange: labMeta.referenceRange,
        loinc: profile?.loinc ?? null,
      },
    ];
  }
  const { data: reported } = await supabase
    .from("lab_orders")
    .update({
      status: "Reported",
      result_value: elaborate,
      results_data: resultsData as any,
      collected_at: collectedAt,
      resulted_at: resultedAt,
    } as any)
    .eq("id", orderId)
    .select("id");
  if (!reported?.length) return;

  // Persist the simulated result into the canonical lab_results table so it
  // survives a refresh and shows up in downstream reports/exports — not just
  // the in-memory lab_orders queue.
  if (labMeta) {
    // The result_value column in lab_results is numeric, so we MUST extract
    // only the raw number from strings like "WBC: 12.8 k/uL [HIGH]". Purely
    // textual results (e.g. "Blood Culture: No growth") have no number and
    // must be persisted as null instead of the formatted string — otherwise
    // PostgREST rejects the insert with an invalid_text_representation error.
    const sample = labMeta.resultExample ?? "";
    const numericMatch = sample.match(/-?\d+(?:\.\d+)?/);
    const result_value = numericMatch ? Number(numericMatch[0]) : null;

    const flagMatch = sample.match(/\[([^\]]+)\]/);
    const flagCode = flagMatch ? flagMatch[1].toUpperCase() : "";
    // flagCode is the raw single-letter code ("L"/"H"/"C"/"N"), not a spelled-out
    // word — match on the code itself. (Previous version compared this against
    // "LOW"/"HIGH"/"CRITICAL" substrings, which a single letter can never contain,
    // so every result silently fell through to NORMAL.)
    const flag =
      flagCode === "C"
        ? "CRITICAL"
        : flagCode === "H"
          ? "HIGH"
          : flagCode === "L"
            ? "LOW"
            : flagCode === "A"
              ? "ABNORMAL"
              : result_value === null
                ? null
                : "NORMAL";

    // Unit: prefer the catalog unit, fall back to parsing it out of the
    // sample (e.g. "12.8 k/uL" -> "k/uL").
    let unit: string | null = labMeta.unit?.trim() || null;
    if (!unit && numericMatch) {
      const afterNumber = sample.slice((numericMatch.index ?? 0) + numericMatch[0].length);
      const unitMatch = afterNumber.match(/^\s*([A-Za-z%/µμ°][A-Za-z0-9%/.^*·µμ°-]*)/);
      unit = unitMatch ? unitMatch[1] : null;
    }

    // Stamp the LOINC on the result at creation so lab_results is coded from
    // the start (it was 0% populated). The source of truth is the ORDER this
    // result is for — lab_orders.loinc_code, set when the order was placed —
    // falling back to the same LAB_PROFILE catalog the order was built from.
    // Never derived from free text here, and left null if neither knows it.
    let resultLoinc: string | null = null;
    let resultLoincDisplay: string | null = null;
    const { data: orderRow } = await supabase
      .from("lab_orders")
      .select("loinc_code, loinc_display")
      .eq("id", orderId)
      .maybeSingle();
    if (orderRow?.loinc_code) {
      resultLoinc = orderRow.loinc_code;
      resultLoincDisplay = orderRow.loinc_display ?? labMeta.name;
    } else if (LAB_PROFILE[labMeta.name]?.loinc) {
      resultLoinc = LAB_PROFILE[labMeta.name].loinc ?? null;
      resultLoincDisplay = labMeta.name;
    }

    const { error: labInsertError } = await supabase.from("lab_results").insert({
      mrn,
      test_name: labMeta.name,
      panel_name: labMeta.name,
      result_value,
      unit,
      reference_range: labMeta.referenceRange || null,
      flag,
      time_drawn: resultedAt,
      loinc_code: resultLoinc,
      loinc_display: resultLoincDisplay,
    } as any);
    if (labInsertError) {
      console.error("[cascadeLab] lab_results insert failed", {
        mrn,
        test_name: labMeta.name,
        result_value,
        unit,
        flag,
        sample,
        error: labInsertError,
      });
    }
  }
}

/** Whether the viewer has this facility open, or none chosen. */
function isOnScreen(facility: string | null): boolean {
  try {
    const active = localStorage.getItem("spehr.activeFacility");
    return !!facility && (!active || active === facility);
  } catch {
    return false;
  }
}

/**
 * Seed an admission with the protocol meds + labs.
 *
 * Both auto and manual admissions follow the same staged cascade:
 * first order at T+20s, 15s between subsequent orders, and each
 * order transitions through its statuses with a 3s gap. Auto
 * admissions respect the global automation switch; manual
 * admissions always seed so the queues pick the patient up.
 */
export async function seedAdmission(
  p: NewPatient,
  /** `room`: the bed the caller has already reserved, so none is looked for. */
  opts: { manual?: boolean; immediate?: boolean; room?: string } = {},
) {
  if (!p.mrn) return;
  const manual = !!opts.manual;
  const immediate = !!opts.immediate;

  if (!manual && !(await getAutomationEnabled())) return;

  // Allocate a physical bed from the facility's bed_management pool.
  // Manual or auto admissions both go through here so the floor grid
  // always reflects the real bed assignment.
  let assignedRoom: string | null = null;
  try {
    assignedRoom = opts.room ?? (await assignBedForPatient(p));
  } catch (e) {
    console.warn("[seedAdmission] bed assignment failed", e);
    // Not "no bed is free": the patient may be in one. The row stays as it is, and the next reconcile tries again.
    if (isOnScreen(p.facility_name))
      toast.error("Beds could not be checked", {
        id: "beds-not-read",
        description: e instanceof BedCheckError ? e.message : readFailed("The beds", null),
      });
    return;
  }
  // Hard guarantee: if no bed could be claimed for this admission, undo
  // the patient row so the network never holds a roomless ghost. The
  // floor census, bed board and "No empty beds available" disclaimer
  // stay perfectly in sync this way.
  if (!assignedRoom) {
    await supabase.from("patients").delete().eq("mrn", p.mrn);
    // Surface the same "No empty beds available" disclaimer used by the
    // manual Admit flow so the on-screen viewer sees automation rejections
    // too — but only when the failed admission is at the facility they
    // are currently viewing, to avoid cross-facility toast noise.
    if (isOnScreen(p.facility_name))
      toast.error("No empty beds available", {
        description: `${p.facility_name} is at full capacity. Please direct the patient to the Patient Lounge until a bed is released.`,
      });
    return;
  }

  const fallbackName = [p.first_name, p.last_name].filter(Boolean).join(" ");
  const patientName = p.name ?? (fallbackName || "Unknown");
  const mrn: string = p.mrn;
  let sex: string | null = null;

  // ------------------------------------------------------------------
  // Intake record — every admission (manual OR ghost) gets a structured
  // case-history record. Manual admits from the Admit modal persist their
  // own before calling seedAdmission, so they are skipped here. For the
  // others it repeats the patient's own row; it is never randomly generated.
  // ------------------------------------------------------------------
  try {
    const { data: row } = await supabase.from("patients").select("*").eq("mrn", mrn).maybeSingle();
    if (row) sex = row.biological_sex ?? row.gender;
    if (row && !loadIntakeFor(row)) {
      const intake = intakeFromPatientRow(row);
      saveIntake(mrn, intake);
      const { data: existingNotes } = await supabase
        .from("clinical_notes")
        .select("id")
        .eq("mrn", mrn)
        .eq("note_type", "Admission Intake (SOAP)")
        .limit(1);
      if (!existingNotes || existingNotes.length === 0) {
        await supabase.from("clinical_notes").insert({
          mrn,
          note_type: "Admission Intake (SOAP)",
          content: intakeToSoap({ ...intake, mrn }),
          author: manual ? "Admitting Provider" : "Ghost AI - Admission Randomizer",
        });
      }
    }
  } catch (e) {
    console.warn("[seedAdmission] intake autofill failed", e);
  }

  // ------------------------------------------------------------------
  // Diagnostics & Medications — owned exclusively by Auto Doc, but
  // inserted through the SAME staged admission cascade timeline as the
  // legacy ghost admission flow. The headless Auto Doc pipeline (DB
  // trigger) handles notes / UMLS / FHIR / discharge; the client below
  // stages the condition-specific orders so the Pharmacy & Lab queues
  // see the live ORDERED → … → ADMINISTERED / REPORTED transitions.
  // ------------------------------------------------------------------
  const department = routeDepartment(p.chief_complaint ?? "");
  const tpl = templateForPresentation(p.chief_complaint, department);
  // The attending of record signs the orders (display only; `ordered_by` stays the automation marker the
  // realtime handlers use to avoid cascading these orders twice).
  const attending = attendingFor(p.facility_name, mrn, department).name;

  const norm = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();
  const [{ data: existingMeds }, { data: existingLabs }] = await Promise.all([
    // Home medications on record are not orders: they must not stop the work-up's own.
    supabase
      .from("medication_orders")
      .select("medication_name, drug_name")
      .eq("patient_mrn", mrn)
      .neq("status", HOME_MEDICATION_STATUS),
    supabase.from("lab_orders").select("test_type").eq("patient_mrn", mrn),
  ]);
  const existingMedNames = new Set(
    (
      (existingMeds as Array<{
        medication_name?: string | null;
        drug_name?: string | null;
      }> | null) ?? []
    )
      .map((m) => norm(m.medication_name ?? m.drug_name))
      .filter(Boolean),
  );
  const existingLabNames = new Set(
    ((existingLabs as Array<{ test_type?: string | null }> | null) ?? [])
      .map((l) => norm(l.test_type))
      .filter(Boolean),
  );

  // Persist the chosen department on the patient so Auto Doc's server-side
  // pipeline (notes / UMLS / FHIR) uses the same condition the client cascade
  // is staging — keeps the two sides perfectly in sync.
  await supabase
    .from("patients")
    .update({ assigned_department: department } as any)
    .eq("mrn", mrn);

  // Kick off the headless Auto Doc pipeline (notes + UMLS code mapping for
  // SNOMED-CT / ICD-10 / LOINC / RxNorm + FHIR + discharge). Idempotent —
  // server short-circuits if the run is already complete. Fire-and-forget
  // so it doesn't delay the staged orders cascade below.
  runAutoDoc({ data: { mrn } }).catch((e) => console.warn("[seedAdmission] runAutoDoc failed", e));

  // Up to 4 meds and 5 labs — the diagnosis-specific work-up (department templates are shorter, so they are unchanged).
  // Automation-only invariant: every ordered med MUST carry an RxNorm code at
  // insert time so the Safety Alerts Engine (which reads `rxnorm_code` on the
  // realtime INSERT event) can evaluate Rule 1 without waiting for async
  // coding. Anything missing a code is skipped, never ordered.
  const finalMeds = tpl.meds
    .filter((m) => !existingMedNames.has(norm(m.name)))
    .filter((m) => !!m.rxnorm)
    .slice(0, 4);
  const finalLabs = tpl.labs.filter((l) => !existingLabNames.has(norm(l.name))).slice(0, 5);

  finalMeds.forEach((m, i) => {
    const t = MED_FIRST_ORDER_DELAY_MS + i * MED_ORDER_GAP_MS;
    const timer = setTimeout(async () => {
      untrackTimer(mrn, timer);
      const { data, error } = await supabase
        .from("medication_orders")
        .insert({
          patient_id: p.id,
          patient_mrn: mrn,
          mrn,
          patient_name: patientName,
          facility_name: p.facility_name,
          medication_name: m.name,
          drug_name: m.name,
          dose: m.dose,
          route: m.route,
          frequency: m.frequency,
          rxnorm_code: m.rxnorm,
          rxnorm_display: m.name,
          ingredient_rxcui: m.rxnorm,
          coding_source: "protocol",
          coded_at: new Date().toISOString(),
          status: "Ordered",
          ordered_by: "Auto Doc",
          ordering_physician: attending,
        })
        .select("id")
        .single();
      if (error || !data) return; // unique-index collision → another client wins
      // Fire the Safety Alerts Engine synchronously with the RxNorm code that
      // was seeded at insert time — do not wait on UMLS. If Rule 1 fires,
      // cascadeMed will observe HELD_SAFETY_REVIEW and abort before the med
      // ever reaches Administered.
      try {
        await runMedicationOrderRules({
          mrn,
          rxnorm_code: m.rxnorm,
          rxnorm_display: m.name,
          medication_name: m.name,
          medication_order_id: data.id,
        });
      } catch (e) {
        console.warn("[safety-alerts] auto-order rule failed", e);
      }
      // Fire-and-forget UMLS re-resolution for audit parity with manual CPOE;
      // it's a no-op patch since the row already carries the protocol code.
      try {
        autoCodeMedication(m.name, { resourceId: data.id, mrn, resolver: "auto-doc-cascade" });
      } catch (e) {
        console.warn("[autoCodeMedication] failed", e);
      }
      cascadeMed(mrn, data.id).catch((e) => console.warn("[cascadeMed] failed", e));
    }, t);
    trackTimer(mrn, timer);
  });

  finalLabs.forEach((l, i) => {
    const t = LAB_FIRST_ORDER_DELAY_MS + i * LAB_ORDER_GAP_MS;
    const sample = sampleForSex(l, l.gen(), sex);
    const resultSummary = `${l.name}: ${sample.value} ${l.unit} [${sample.flag}] (ref ${sample.ref} ${l.unit})`;
    const timer = setTimeout(async () => {
      untrackTimer(mrn, timer);
      const { data, error } = await supabase
        .from("lab_orders")
        .insert({
          patient_mrn: mrn,
          patient_name: patientName,
          facility_name: p.facility_name ?? "Memorial Hospital",
          requested_by: attending,
          test_type: l.name,
          clinical_condition: tpl.condition,
          status: "Ordered",
          ordered_by: "Auto Doc",
          loinc_code: l.loinc,
          loinc_display: l.name,
          coding_source: "protocol",
          coded_at: new Date().toISOString(),
          // `source` is a required column on lab_orders; previously missing
          // here (masked by an `as any` cast on the insert), which silently
          // failed every single auto-doc-cascade lab order via a Postgres
          // not-null-violation that `if (error || !data) return;` swallowed.
          source: "auto-doc-cascade",
        } as any)
        .select("id")
        .single();
      if (error || !data) return;
      cascadeLab(mrn, data.id, resultSummary, {
        name: l.name,
        unit: l.unit,
        referenceRange: sample.ref,
        resultExample: `${sample.value} ${l.unit} [${sample.flag}]`,
        numericValue: sample.value,
        flagCode: sample.flag,
      }).catch((e) => console.warn("[cascadeLab] failed", e));
    }, t);
    trackTimer(mrn, timer);
  });
}

export function useAIAutomation() {
  const seeded = useRef<Set<string>>(new Set());
  const automationEnabled = useAutomationEnabled();

  useEffect(() => {
    if (!automationEnabled) return;
    // Hydrate NLP custom rules / banned tokens from Supabase on boot so the
    // synchronous detectBanned() cache reflects facility-specific overrides.
    ensureNlpRulesHydrated().catch(() => {});
    // Orphan sweeper — finalize only VERY stale rows (>30 min) so a
    // closed tab mid-cascade doesn't strand pending rows forever, but
    // active staged cascades (which finish in ~60s) are never touched.
    const sweepOrphans = async () => {
      const cutoff = new Date(Date.now() - 30 * 60_000).toISOString();
      const nowIso = new Date().toISOString();
      await supabase
        .from("medication_orders")
        .update({ status: "Administered", administered_at: nowIso } as any)
        .lt("created_at", cutoff)
        .in("status", [
          "Ordered",
          "Pending",
          "Pending Verification",
          "Dispensed",
          "ORDERED",
          "PENDING",
          "PENDING_VERIFICATION",
          "DISPENSED",
        ]);
      await supabase
        .from("lab_orders")
        .update({ status: "Reported", resulted_at: nowIso } as any)
        .lt("created_at", cutoff)
        .in("status", ["Ordered", "Processing", "ORDERED", "PROCESSING"]);
    };
    sweepOrphans().catch(() => {});
    const sweepInterval = setInterval(() => {
      sweepOrphans().catch(() => {});
    }, 5 * 60_000);

    // Backfill any admitted patient that has NO orders yet (e.g. admitted
    // while the tab was closed). Patients that already have orders are
    // skipped — the cascade for them is owned by whatever tab seeded them.
    const reconcileActiveAdmissions = async () => {
      const { data } = await supabase
        .from("patients")
        .select(
          "id, mrn, first_name, last_name, name, facility_name, chief_complaint, age, gender, dob, snomed_codes, icd10_codes",
        )
        .eq("status", "Admitted")
        .not("mrn", "is", null)
        .order("admission_time", { ascending: false })
        .limit(100);
      for (const p of (data as Array<
        NewPatient & { snomed_codes?: string[] | null; icd10_codes?: string[] | null }
      > | null) ?? []) {
        if (!p.mrn) continue;
        // Backfill Auto Doc codes for any admission missing SNOMED-CT or
        // ICD-10 (Auto Doc is idempotent — completed runs short-circuit).
        const needsCodes =
          !(p.snomed_codes && p.snomed_codes.length) || !(p.icd10_codes && p.icd10_codes.length);
        if (needsCodes) {
          runAutoDoc({ data: { mrn: p.mrn } }).catch((e) =>
            console.warn("[admission-reconcile] runAutoDoc failed", e),
          );
        }
        const [{ count: medCount }, { count: labCount }] = await Promise.all([
          supabase
            .from("medication_orders")
            .select("id", { count: "exact", head: true })
            .eq("patient_mrn", p.mrn),
          supabase
            .from("lab_orders")
            .select("id", { count: "exact", head: true })
            .eq("patient_mrn", p.mrn),
        ]);
        if ((medCount ?? 0) > 0 || (labCount ?? 0) > 0) continue;
        await seedAdmission(p).catch((e) => console.warn("[admission-reconcile] seed failed", e));
      }
    };
    reconcileActiveAdmissions().catch((e) => console.warn("[admission-reconcile] failed", e));

    const channel = supabase
      .channel("admission-randomizer")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "patients" },
        (payload) => {
          const p = payload.new as NewPatient;
          if (!p?.id || seeded.current.has(p.id)) return;
          seeded.current.add(p.id);
          seedAdmission(p).catch((e) => console.warn("[admission-randomizer] seed failed", e));
        },
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "patients" },
        (payload) => {
          const mrn = (payload.old as any)?.mrn;
          if (!mrn) return;
          startBedCleaningCycle(mrn).catch((e) =>
            console.warn("[discharge] startBedCleaningCycle failed", e),
          );
        },
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "patients" },
        (payload) => {
          const newRow = payload.new as any;
          const oldRow = payload.old as any;
          if (
            (oldRow?.status ?? "").toLowerCase() === "admitted" &&
            (newRow?.status ?? "").toLowerCase() === "discharged" &&
            newRow?.mrn
          ) {
            startBedCleaningCycle(newRow.mrn).catch((e) =>
              console.warn("[discharge-update] startBedCleaningCycle failed", e),
            );
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "medication_orders" },
        (payload) => {
          const o = payload.new as InsertedOrder;
          const mrn = o.patient_mrn ?? o.mrn;
          const source = (o.ordered_by ?? "").toLowerCase();
          if (!mrn || (o.status ?? "").toLowerCase() !== "ordered") return;
          // Only auto-cascade truly manual physician orders. Admission
          // workflow / randomizer / bedside RN orders own their own
          // staged cascade — do NOT short-circuit them here.
          if (
            source.includes("admission randomizer") ||
            source.includes("admission workflow") ||
            source.includes("bedside rn") ||
            source.includes("ghost ai") ||
            source.includes("auto doc")
          )
            return;
          (async () => {
            // Safety-critical: this IS the "Automation ON" auto-approval
            // decision point for orders inserted straight to "Ordered"
            // (e.g. the bedside Write Orders dialog). It must run the same
            // allergy-conflict check (Safety Alerts Engine Rule 1/2) that a
            // manually-verified order goes through — never assume the
            // independent useSafetyAlertsWatcher realtime subscriber, or
            // the inserting page's own fire-and-forget autoCodeMedication
            // call, will win a race against this cascade. Await it
            // directly so the check is guaranteed to run before this
            // order is ever allowed to auto-dispense.
            let rxnormCode = o.rxnorm_code ?? null;
            let rxnormDisplay = o.rxnorm_display ?? null;
            if (!rxnormCode) {
              // The order was inserted without a resolved RxNorm code
              // (e.g. a plain-text drug name picked without a terminology
              // suggestion). Resolve it here, synchronously, rather than
              // letting this gate wave the order through uncoded — an
              // uncoded order can never be checked against the allergy
              // value sets, so it must never be treated as "checked, no
              // conflict found".
              try {
                const resolved = await resolveConcept(
                  o.medication_name ?? o.drug_name ?? "",
                  "RXNORM",
                  {
                    resourceType: "medication_orders",
                    resourceId: o.id,
                    mrn,
                    resolver: "order-cascade-gate",
                  },
                );
                if (resolved) {
                  rxnormCode = resolved.code;
                  rxnormDisplay = resolved.display;
                  await supabase
                    .from("medication_orders")
                    .update({
                      rxnorm_code: resolved.code,
                      rxnorm_display: resolved.display,
                      coding_source: resolved.source,
                      coded_at: new Date().toISOString(),
                    } as any)
                    .eq("id", o.id);
                }
              } catch (e) {
                console.warn("[order-cascadeMed] rxnorm resolution failed", e);
              }
            }
            try {
              await runMedicationOrderRules({
                mrn,
                rxnorm_code: rxnormCode,
                rxnorm_display: rxnormDisplay,
                medication_name: o.medication_name,
                drug_name: o.drug_name,
                medication_order_id: o.id,
              });
            } catch (e) {
              console.warn("[order-cascadeMed] safety-alert check failed", e);
            }
            const { data: freshRow } = await supabase
              .from("medication_orders")
              .select("status")
              .eq("id", o.id)
              .maybeSingle();
            const freshStatus = String((freshRow as any)?.status ?? "").toUpperCase();
            if (/^(HELD_SAFETY_REVIEW|REJECTED|CANCEL)/.test(freshStatus)) {
              // Conflict found — order is held for pharmacist verification
              // exactly as a manual-verification order would be. Do NOT
              // auto-dispense.
              return;
            }
            await cascadeMed(mrn, o.id);
          })().catch((e) => console.warn("[order-cascadeMed] failed", e));
        },
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "lab_orders" },
        (payload) => {
          const o = payload.new as InsertedOrder;
          const mrn = o.patient_mrn ?? o.mrn;
          const source = (o.ordered_by ?? "").toLowerCase();
          if (!mrn || (o.status ?? "").toLowerCase() !== "ordered") return;
          if (
            source.includes("admission randomizer") ||
            source.includes("admission workflow") ||
            source.includes("bedside rn") ||
            source.includes("ghost ai") ||
            source.includes("auto doc")
          )
            return;
          (async () => {
            const testType = o.test_type ?? "Lab";
            const tmpl = findLabTemplateByName(testType);
            if (tmpl) {
              const { data: pt } = await supabase
                .from("patients")
                .select("gender")
                .eq("mrn", mrn)
                .maybeSingle();
              const sample = sampleForSex(tmpl, tmpl.gen(), pt?.gender);
              const nowIso = new Date().toISOString();
              await supabase
                .from("lab_orders")
                .update({
                  loinc_code: tmpl.loinc,
                  loinc_display: tmpl.name,
                  coding_source: "protocol",
                  coded_at: nowIso,
                } as any)
                .eq("id", o.id);
              const summary = `${tmpl.name}: ${sample.value} ${tmpl.unit} [${sample.flag}] (ref ${sample.ref} ${tmpl.unit})`;
              await cascadeLab(mrn, o.id, summary, {
                name: tmpl.name,
                unit: tmpl.unit,
                referenceRange: sample.ref,
                resultExample: `${sample.value} ${tmpl.unit} [${sample.flag}]`,
                numericValue: sample.value,
                flagCode: sample.flag,
              });
              return;
            }
            const hit = lookupLabLoinc(testType);
            if (hit) {
              const nowIso = new Date().toISOString();
              await supabase
                .from("lab_orders")
                .update({
                  loinc_code: hit.code,
                  loinc_display: hit.display,
                  coding_source: "umls",
                  coded_at: nowIso,
                } as any)
                .eq("id", o.id);
            }
            // No condition-specific LabTemplate matched above. Rather than
            // writing the literal word "resulted" with no unit/reference
            // range (H5 — that string leaked verbatim into the Lab Board,
            // the chart, the discharge summary and myspehr's Lab Reports),
            // fall back to the same master lab catalog + deterministic
            // value generator the patient chart's "Recent Labs" widget
            // uses (fallback-labs.ts), so any catalog-known test type still
            // gets a real numeric value, a real unit and a real reference
            // range. Seeded off the order id so re-renders are stable.
            const catalogHit = LAB_CATALOG.find(
              (l) => l.name.trim().toLowerCase() === testType.trim().toLowerCase(),
            );
            if (catalogHit) {
              const seed = seededHash("lab-order:" + o.id);
              const valueStr = mockLabValue(catalogHit, seed);
              const numericValue = Number.parseFloat(valueStr);
              const unitSuffix = catalogHit.unit ? ` ${catalogHit.unit}` : "";
              if (!Number.isNaN(numericValue)) {
                const summary = `${catalogHit.name}: ${valueStr}${unitSuffix} [NORMAL] (ref ${catalogHit.referenceRange}${unitSuffix})`;
                await cascadeLab(mrn, o.id, summary, {
                  name: catalogHit.name,
                  unit: catalogHit.unit,
                  referenceRange: catalogHit.referenceRange,
                  resultExample: `${valueStr}${unitSuffix} [NORMAL]`,
                  numericValue,
                  flagCode: "N",
                });
              } else {
                // Qualitative result (e.g. "Negative") — no numeric flag.
                await cascadeLab(
                  mrn,
                  o.id,
                  `${catalogHit.name}: ${valueStr} (ref ${catalogHit.referenceRange})`,
                );
              }
              return;
            }
            // Truly unrecognized free-text test type — no catalog or
            // protocol entry anywhere to draw a plausible value/unit/range
            // from. Keep a clearly-labeled pending state instead of a bare
            // "resulted" (which reads like a fabricated result value).
            await cascadeLab(mrn, o.id, `${testType}: pending manual review (no reference data)`);
          })().catch((e) => console.warn("[order-cascadeLab] failed", e));
        },
      )
      .subscribe();

    // Bed cleaning phase progression (Cleaning → Disinfecting → Making Bed →
    // Available) is now advanced server-side by pg_cron
    // (public.advance_bed_turnover()) so it keeps running with no dashboard
    // tab open — see the BED_PHASE_MS comment above.

    return () => {
      supabase.removeChannel(channel);
      clearAllTimers();
      clearInterval(sweepInterval);
    };
  }, [automationEnabled]);
}
