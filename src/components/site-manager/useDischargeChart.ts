import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { MatchableValueSet, NarrativeVitals } from "@/lib/discharge-narrative";
import {
  loadDischargeExtras,
  type DischargeExtras,
} from "../../../supabase/functions/_shared/operations-uses";

export interface CensusPatient {
  id: string;
  mrn: string | null;
  first_name: string | null;
  last_name: string | null;
  name: string | null;
  chief_complaint: string | null;
  status: string | null;
  admission_time: string | null;
  discharge_time: string | null;
  discharge_summary: string | null;
  dob: string | null;
  allergies: string | null;
  environmental_allergies: string | null;
  age: number | null;
  gender: string | null;
  icd10_codes: string[] | null;
  snomed_codes: string[] | null;
  diagnosis: string | null;
  past_medical_history: string | null;
  past_surgical_history: string | null;
  primary_care_physician: string | null;
}

export interface MedAdminRow {
  medication_name: string | null;
  drug_name: string | null;
  dose: string | null;
  route: string | null;
  status: string | null;
  ordered_by: string | null;
  administered_at: string | null;
  created_at?: string | null;
  rxnorm_code?: string | null;
  display_name?: string | null;
  frequency?: string | null;
}

export interface LabResultRow {
  test_type: string | null;
  status: string | null;
  result_value: string | null;
  requested_by: string | null;
  ordered_by: string | null;
  collected_at: string | null;
  created_at: string | null;
  loinc_code?: string | null;
  display_name?: string | null;
  value_numeric?: number | null;
  unit?: string | null;
  abnormal_flag?: string | null;
}

export interface AllergyRow {
  substance: string | null;
  reaction: string | null;
  severity: string | null;
  status: string | null;
  category?: string | null;
  substance_rxcui?: string | null;
  substance_snomed?: string | null;
}

export interface RadiologyOrderRow {
  exam_type: string | null;
  modality: string | null;
  body_part: string | null;
  status: string | null;
  report_text: string | null;
  impression: string | null;
  ordered_at: string | null;
  resulted_at: string | null;
  snomed_display?: string | null;
}

export interface ProcedureRow {
  display_text: string | null;
  status: string | null;
  performed_at: string | null;
  cpt_code: string | null;
  cpt_display: string | null;
  snomed_display: string | null;
  performed_by: string | null;
}

export interface DischargeChart {
  /** What the clinician typed at the discharge, word for word; null when nobody did. */
  clinicianNote: string | null;
  meds: MedAdminRow[];
  labs: LabResultRow[];
  allergies: AllergyRow[];
  /** False: the allergy list could not be read, which is not the same as no allergies. */
  allergiesRead: boolean;
  imaging: RadiologyOrderRow[];
  procedures: ProcedureRow[];
  vitals: NarrativeVitals | null;
  valueSets: MatchableValueSet[];
  /** The coded follow-up rule and instructions, the same ones the discharge worker uses. */
  extras: DischargeExtras;
  /** The parts of the chart that could not be read, in words. */
  failed: string[];
}

/**
 * Everything the discharge summary is made of. The coded tables come first; the order tables stand in for stays from
 * before the coded ones were written.
 */
async function loadChart(patient: CensusPatient, mrn: string): Promise<DischargeChart> {
  const extrasLoading = loadDischargeExtras(supabase, { mrn, patient });
  const [
    noteRes,
    obsRes,
    medReqRes,
    legacyMedsRes,
    legacyLabsRes,
    allergyRes,
    imagingRes,
    procedureRes,
    vitalsRes,
    valueSetRes,
  ] = await Promise.all([
    supabase
      .from("clinical_notes")
      .select("content, author")
      .eq("mrn", mrn)
      .eq("note_type", "DISCHARGE_SUMMARY")
      .order("created_at", { ascending: false })
      .limit(1),
    supabase
      .from("observations")
      .select(
        "loinc_code, display_name, value, value_numeric, unit, abnormal_flag, status, recorded_at",
      )
      .eq("patient_mrn", mrn)
      .order("recorded_at", { ascending: true }),
    supabase
      .from("medication_requests")
      .select(
        "rxnorm_code, display_name, dosage, route, frequency, status, intent, ordered_at, requester",
      )
      .eq("patient_mrn", mrn)
      .order("ordered_at", { ascending: true }),
    supabase
      .from("medication_orders")
      .select(
        "medication_name, drug_name, dose, route, status, ordered_by, administered_at, created_at",
      )
      .eq("patient_mrn", mrn)
      .order("administered_at", { ascending: true }),
    supabase
      .from("lab_orders")
      .select("test_type, status, result_value, requested_by, ordered_by, collected_at, created_at")
      .eq("patient_mrn", mrn)
      .order("collected_at", { ascending: true }),
    supabase
      .from("allergies")
      .select("substance, reaction, severity, status, substance_rxcui, substance_snomed")
      .eq("mrn", mrn),
    supabase
      .from("radiology_orders")
      .select(
        "exam_type, modality, body_part, status, report_text, impression, ordered_at, resulted_at, snomed_display",
      )
      .eq("patient_mrn", mrn)
      .order("ordered_at", { ascending: true }),
    supabase
      .from("procedures")
      .select(
        "display_text, status, performed_at, cpt_code, cpt_display, snomed_display, performed_by",
      )
      .eq("mrn", mrn)
      .order("performed_at", { ascending: true }),
    // The only examination the document may cite.
    supabase
      .from("vitals")
      .select("hr, bp_systolic, bp_diastolic, spo2, temp_c, rr, recorded_at")
      .eq("mrn", mrn)
      .order("recorded_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    // For the check of the discharge medicines against the recorded allergies.
    supabase.from("custom_value_sets").select("name, codes").eq("status", "published"),
  ]);

  const obsRows = (obsRes.data ?? []) as Array<{
    loinc_code: string | null;
    display_name: string | null;
    value: string | null;
    value_numeric: number | null;
    unit: string | null;
    abnormal_flag: string | null;
    status: string | null;
    recorded_at: string | null;
  }>;
  const mappedLabs: LabResultRow[] =
    obsRows.length > 0
      ? obsRows.map((o) => ({
          test_type: o.display_name,
          status: o.status === "final" ? "Resulted" : o.status,
          result_value: o.value ?? (o.value_numeric != null ? String(o.value_numeric) : null),
          requested_by: null,
          ordered_by: "Auto Doc",
          collected_at: o.recorded_at,
          created_at: o.recorded_at,
          loinc_code: o.loinc_code,
          display_name: o.display_name,
          value_numeric: o.value_numeric,
          unit: o.unit,
          abnormal_flag: o.abnormal_flag,
        }))
      : ((legacyLabsRes.data ?? []) as LabResultRow[]);

  const mrRows = (medReqRes.data ?? []) as Array<{
    rxnorm_code: string | null;
    display_name: string | null;
    dosage: string | null;
    route: string | null;
    frequency: string | null;
    status: string | null;
    ordered_at: string | null;
    requester: string | null;
  }>;
  const mappedMeds: MedAdminRow[] =
    mrRows.length > 0
      ? mrRows.map((m) => ({
          medication_name: m.display_name,
          drug_name: m.display_name,
          dose: m.dosage,
          route: m.route,
          status:
            (m.status ?? "").toLowerCase() === "completed"
              ? "Administered"
              : (m.status ?? "active"),
          ordered_by: m.requester ?? "Auto Doc",
          administered_at: m.ordered_at,
          created_at: m.ordered_at,
          rxnorm_code: m.rxnorm_code,
          display_name: m.display_name,
          frequency: m.frequency,
        }))
      : ((legacyMedsRes.data ?? []) as MedAdminRow[]);

  const note = noteRes.data?.[0];
  const parts: [string, { error: unknown }][] = [
    ["discharge note", noteRes],
    ["results", obsRows.length > 0 ? obsRes : { error: obsRes.error ?? legacyLabsRes.error }],
    [
      "medicines",
      mrRows.length > 0 ? medReqRes : { error: medReqRes.error ?? legacyMedsRes.error },
    ],
    ["allergies", allergyRes],
    ["imaging", imagingRes],
    ["procedures", procedureRes],
    ["vital signs", vitalsRes],
    ["allergy check of the medicines", valueSetRes],
  ];
  return {
    clinicianNote: note?.author === "Clinician - Manual Discharge" ? (note.content ?? null) : null,
    meds: mappedMeds,
    labs: mappedLabs,
    allergies: allergyRes.data ?? [],
    allergiesRead: !allergyRes.error,
    imaging: imagingRes.data ?? [],
    procedures: procedureRes.data ?? [],
    vitals: vitalsRes.data ?? null,
    valueSets: (valueSetRes.data ?? []) as MatchableValueSet[],
    extras: await extrasLoading,
    failed: parts.filter(([, res]) => res.error).map(([name]) => name),
  };
}

/** The chart behind a discharge summary; null while it is read. */
export function useDischargeChart(patient: CensusPatient) {
  const [chart, setChart] = useState<DischargeChart | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setChart(null);
    if (patient.mrn)
      void loadChart(patient, patient.mrn).then((c) => {
        if (current) setChart(c);
      });
    return () => {
      current = false;
    };
  }, [patient, attempt]);
  return { chart, reload: () => setAttempt((n) => n + 1) };
}
