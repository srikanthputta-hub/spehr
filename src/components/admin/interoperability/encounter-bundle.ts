import { supabase } from "@/integrations/supabase/client";
import { OLD_ID_RE } from "@/hooks/useBackgroundFhirSync";
import { buildEncounterBundle } from "@/lib/fhir-bundle";

export interface Encounter {
  mrn: string;
  name: string | null;
  facility_name: string | null;
  admission_time: string | null;
  discharge_time: string | null;
  status: string | null;
  chief_complaint: string | null;
}

export type Bundle = ReturnType<typeof buildEncounterBundle>;

/** Reads the whole record of one admission and writes it as a FHIR transaction. Throws when any part cannot be read. */
export async function readBundle(e: Encounter): Promise<Bundle> {
  const newest = { ascending: false };
  const [patient, labs, meds, notes, allergies, reactions, imaging] = await Promise.all([
    supabase.from("patients").select("*").eq("mrn", e.mrn).maybeSingle(),
    supabase
      .from("lab_orders")
      .select("id, test_type, result_value, status, collected_at, created_at, loinc_code")
      .eq("patient_mrn", e.mrn)
      .order("created_at", newest)
      .limit(40),
    supabase
      .from("medication_orders")
      .select(
        "id, drug_name, drug, medication_name, dose, route, status, ordering_physician, ordered_by, administered_at, approved_at, created_at",
      )
      .eq("patient_mrn", e.mrn)
      .order("created_at", newest)
      .limit(40),
    supabase
      .from("clinical_notes")
      .select("id, note_type, author, content, created_at")
      .eq("mrn", e.mrn)
      .order("created_at", newest)
      .limit(20),
    supabase
      .from("allergies")
      .select("id, substance, reaction, severity, substance_rxcui, substance_snomed")
      .eq("mrn", e.mrn)
      .limit(40),
    supabase
      .from("allergy_reactions")
      .select(
        "allergy_id, manifestation, severity, snomed_code, snomed_display, meddra_code, meddra_display",
      )
      .eq("mrn", e.mrn)
      .limit(80),
    supabase
      .from("radiology_orders")
      .select(
        "id, exam_type, modality, body_part, clinical_indication, snomed_code, snomed_display, report_text, impression, requested_by, ordered_at, resulted_at, created_at",
      )
      .eq("patient_mrn", e.mrn)
      .order("created_at", newest)
      .limit(50),
  ]);
  const failed = [patient, labs, meds, notes, allergies, reactions, imaging].find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);
  const p = patient.data;
  type Input = Parameters<typeof buildEncounterBundle>[0];
  return buildEncounterBundle({
    patient: {
      mrn: e.mrn,
      name: p?.name ?? e.name,
      first_name: p?.first_name ?? null,
      last_name: p?.last_name ?? null,
      dob: p?.dob ?? null,
      gender: p?.gender ?? null,
      biological_sex: p?.biological_sex ?? null,
      address: p?.address ?? null,
      phone: p?.phone ?? null,
      facility_name: p?.facility_name ?? e.facility_name,
      admission_time: p?.admission_time ?? e.admission_time,
      discharge_time: p?.discharge_time ?? e.discharge_time,
      status: p?.status ?? e.status,
      chief_complaint: p?.chief_complaint ?? e.chief_complaint,
      diagnosis: p?.diagnosis ?? null,
      discharge_summary: p?.discharge_summary ?? null,
      bp: p?.bp ?? null,
      hr: p?.hr ?? null,
      rr: p?.rr ?? null,
      spo2: p?.spo2 ?? null,
      temp: p?.temp ?? null,
      allergies: p?.allergies ?? null,
    } as Input["patient"],
    labs: (labs.data ?? []) as Input["labs"],
    meds: (meds.data ?? []) as Input["meds"],
    notes: (notes.data ?? []) as Input["notes"],
    allergies: (allergies.data ?? []).map((a) => ({
      ...a,
      reactions: (reactions.data ?? []).filter((r) => r.allergy_id === a.id),
    })) as Input["allergies"],
    radiologyOrders: (imaging.data ?? []) as unknown as Input["radiologyOrders"],
  });
}

const SCANNED_TYPES = [
  "Condition",
  "AllergyIntolerance",
  "MedicationRequest",
  "MedicationAdministration",
  "Observation",
  "Composition",
];

/** True for the older way of naming resources, which could leave two copies of one fact on the server. */
export const hasOldId = (id: unknown) => OLD_ID_RE.test(String(id ?? ""));

/** Looks on the FHIR server for resources of this patient that still have an old id. Throws when it cannot look. */
export async function scanForDuplicates(mrn: string): Promise<{ total: number; old: string[] }> {
  let total = 0;
  const old: string[] = [];
  for (const type of SCANNED_TYPES) {
    const { data, error } = await supabase.functions.invoke("fhir-proxy", {
      body: { method: "GET", path: type, query: { patient: mrn, _count: "200", _elements: "id" } },
    });
    if (error) throw error;
    const entries: { resource?: { id?: string } }[] = Array.isArray(data?.entry) ? data.entry : [];
    total += entries.length;
    for (const e of entries) if (hasOldId(e.resource?.id)) old.push(`${type}/${e.resource!.id}`);
  }
  return { total, old };
}

export async function sendBundle(mrn: string, bundle: Bundle) {
  const { data, error } = await supabase.functions.invoke("fhir-proxy", { body: { mrn, bundle } });
  if (error) throw error;
  if (data?.success === false) throw new Error(data?.error ?? `Status ${data?.status}`);
}
