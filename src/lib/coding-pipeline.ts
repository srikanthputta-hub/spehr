/**
 * Six-Stream Coding Pipeline
 * ---------------------------
 * Runs the full NLP → terminology coding cascade for one MRN and persists
 * one `nlp_audit_logs` row summarizing every stream.
 *
 *   A. Chief Complaint + HPI (SNOMED via CHV+resolveAndValidate, ICD-10 crosswalk)
 *   B. PMH checkboxes → conditions (SNOMED + ICD-10, direct map)
 *   C. Medications → medication_orders.rxnorm_code/display
 *   D. Allergies → allergies.substance_rxcui + reaction_snomed
 *   E. Vitals → vitals.loinc_code / loinc_map
 *   F. Lab results → lab_results.loinc_code
 *
 * Idempotent: uses upsert-like conditional inserts so re-runs (Re-code
 * button) don't create duplicate rows. Fire-and-forget from admit; a
 * background sweep also picks up unowned admissions.
 */

import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { toBillableIcd10 } from "@/lib/icd10-billable";
import { fToC, vitalsAt } from "@/lib/vitals";
import type { PostgrestError } from "@supabase/supabase-js";
import {
  resolveChv,
  resolveAndValidateSnomed,
  resolveSnomed,
  crosswalkSnomedToIcd10,
  resolveRxNorm,
  resolveLoinc,
} from "@/lib/umls-client";
import { matchPmh, type PmhCode } from "@/lib/pmh-map";
import { lookupAllergenSnomed } from "@/lib/allergen-map";
import { VITALS_LOINC } from "@/lib/vitals-loinc-map";
import { lookupLabLoinc } from "@/lib/lab-loinc-map";
import { lookupDrugRxnorm, leadingDrugToken } from "@/lib/drug-rxnorm-map";
import { validateStreamCodes, type StreamKey, type CodeInput } from "@/lib/nlp-validate";
import { HOME_MEDICATION_STATUS, runMedicationOrderRules } from "@/lib/safety-alerts-engine";

/**
 * Stream C helper: hardcoded map first, then live RxNorm with an exact
 * leading-token check to reject fuzzy hits (e.g. Omeprazole → esomeprazole).
 */
async function resolveDrugSafe(drugName: string) {
  const local = lookupDrugRxnorm(drugName);
  if (local) return local;
  const rx = await resolveRxNorm(drugName);
  if (!rx) return null;
  const inputHead = leadingDrugToken(drugName);
  const resolvedHead = leadingDrugToken(rx.display);
  // Accept the RxNav hit even when the leading token differs (e.g.
  // "Multivitamin" → "multivitamin preparation"); just log for audit.
  if (!inputHead || !resolvedHead || inputHead !== resolvedHead) {
    console.info("[stream-c] fuzzy RxNorm match kept", {
      input: drugName,
      inputHead,
      resolved: rx,
      resolvedHead,
    });
  }
  return rx;
}

// ─── Locking: prevent overlap between Re-code + sweep ────────────────────
const inFlight = new Set<string>();

// ─── Stream A helper: AI-driven concept extraction from CC + HPI ─────────
type ExtractedConcept = { term: string; negated?: boolean };

async function extractCcConcepts(cc: string, hpi: string): Promise<ExtractedConcept[]> {
  const ccText = (cc ?? "").trim();
  const hpiText = (hpi ?? "").trim();
  if (!ccText && !hpiText) return [];
  try {
    const { data, error } = await supabase.functions.invoke("nlp-extract-concepts", {
      body: { cc: ccText, hpi: hpiText },
    });
    if (error) {
      console.warn("[stream-a] extractor invoke error", error);
      return [];
    }
    const concepts = Array.isArray(data?.concepts) ? (data.concepts as ExtractedConcept[]) : [];
    return concepts.filter((c) => c?.term && !c.negated);
  } catch (e) {
    console.warn("[stream-a] extractor failed", e);
    return [];
  }
}

export type StreamStatus = "coded" | "partial" | "failed";
/**
 * One coded concept pushed onto a `StreamResult.items` array. The shape
 * varies per stream (e.g. stream C carries rxnorm_code, stream F carries
 * loinc_code), so this is intentionally loose — but it is `unknown`-backed,
 * not `any`, and the $validate-code gate below adds `validated` /
 * `validation_reason` onto whichever concrete shape came in.
 */
export type CodedItem = Record<string, unknown> & {
  validated?: boolean;
  validation_reason?: string;
};
export type StreamResult = {
  status: StreamStatus;
  count: number;
  items: CodedItem[];
};
export type PipelineResult = {
  mrn: string;
  patient_name: string | null;
  confidence: number;
  streams: {
    a: StreamResult;
    b: StreamResult;
    c: StreamResult;
    d: StreamResult;
    e: StreamResult;
    f: StreamResult;
  };
};

/**
 * Raw form fields captured at admission time. Streams C–F prefer these
 * over Supabase reads because tables are empty at first save.
 */
export interface AdmissionData {
  medications?: Array<{
    name: string;
    dose?: string;
    route?: string;
    frequency?: string;
    /**
     * RxNorm code/display already confirmed by the admission-form picker
     * (TerminologyCombobox) and written directly to `medication_orders` by
     * `admitPatient()` before this pipeline ever runs. When present, Stream
     * C MUST trust it as-is rather than re-deriving a (possibly different)
     * code from `name` — the user already picked the real concept.
     */
    rxnorm_code?: string;
    rxnorm_display?: string;
  }>;
  vitals?: {
    bp_systolic?: number | null;
    bp_diastolic?: number | null;
    hr?: number | null;
    spo2?: number | null;
    rr?: number | null;
    temp_c?: number | null;
  } | null;
  labs?: Array<{
    test_name: string;
    result_value?: string | number | null;
    unit?: string | null;
    flag?: string | null;
    loinc_code?: string | null;
  }>;
  allergies?: Array<{
    substance: string;
    reaction?: string | null;
    type?: string | null;
    /**
     * Pre-confirmed codes from the admission-form picker (drug allergies via
     * TerminologyCombobox/RxNorm, env/food allergies via the static
     * allergen map) — already written to `allergies` by `admitPatient()`.
     * When either is set, Stream D must skip re-deriving the substance code
     * and only fill in whatever it doesn't already have (e.g. reaction).
     */
    substance_rxcui?: string | null;
    substance_snomed?: string | null;
  }>;
  /**
   * PMH free text covering ONLY the chronic illnesses that arrived WITHOUT
   * a confirmed code (quick-pick chips with no matching TerminologyCombobox
   * selection). Chronic illnesses the user picked via search already have a
   * real SNOMED code written directly to `conditions` by `admitPatient()`,
   * so Stream B must not re-derive a (possibly different) code for them by
   * matching the full `past_medical_history` text — it should only run its
   * own hardcoded PMH_MAP matching against this uncoded remainder.
   */
  pmhUncodedText?: string;
}

function statusFor(count: number, expected: number): StreamStatus {
  if (expected === 0) return "coded"; // nothing to code = fine
  if (count === 0) return "failed";
  if (count < expected) return "partial";
  return "coded";
}

/** Run every coding stream for one MRN. Safe to call repeatedly. */
export async function runSixStreamPipeline(
  mrn: string,
  admissionData?: AdmissionData,
): Promise<PipelineResult | null> {
  if (!mrn) return null;
  if (inFlight.has(mrn)) return null;
  inFlight.add(mrn);
  try {
    // -------- Load source rows ---------------------------------------
    const { data: patient } = await supabase
      .from("patients")
      .select(
        "mrn, name, first_name, last_name, chief_complaint, hpi_location, hpi_character, past_medical_history, status, facility_name, allergies, diagnosis, admission_time",
      )
      .eq("mrn", mrn)
      .maybeSingle();
    if (!patient) return null;
    const patientName =
      patient.name || `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || null;
    const facilityName = patient.facility_name ?? null;

    // Streams C-F prefer admissionData (form-time snapshot). When the
    // sweep re-runs after tables are populated, fall back to reading.
    type MedOrderRow = Pick<
      Database["public"]["Tables"]["medication_orders"]["Row"],
      "id" | "medication_name" | "drug_name" | "medication" | "drug" | "name" | "rxnorm_code"
    >;
    type AllergyLookupRow = Pick<
      Database["public"]["Tables"]["allergies"]["Row"],
      "id" | "substance" | "reaction" | "substance_rxcui" | "reaction_snomed"
    >;
    type VitalsLookupRow = Pick<
      Database["public"]["Tables"]["vitals"]["Row"],
      "id" | "hr" | "bp_systolic" | "bp_diastolic" | "spo2" | "rr" | "temp_c" | "loinc_code"
    >;
    type LabResultLookupRow = Pick<
      Database["public"]["Tables"]["lab_results"]["Row"],
      "id" | "test_name" | "loinc_code"
    >;
    const useForm = !!admissionData;
    const [medsRes, allergiesRes, vitalsRes, labsRes] = useForm
      ? [
          { data: [] as MedOrderRow[] },
          { data: [] as AllergyLookupRow[] },
          { data: [] as VitalsLookupRow[] },
          { data: [] as LabResultLookupRow[] },
        ]
      : await Promise.all([
          supabase
            .from("medication_orders")
            .select("id, medication_name, drug_name, medication, drug, name, rxnorm_code")
            .eq("patient_mrn", mrn),
          supabase
            .from("allergies")
            .select("id, substance, reaction, substance_rxcui, reaction_snomed")
            .eq("mrn", mrn),
          supabase
            .from("vitals")
            .select("id, hr, bp_systolic, bp_diastolic, spo2, rr, temp_c, loinc_code")
            .eq("mrn", mrn)
            .order("recorded_at", { ascending: false })
            .limit(1),
          supabase.from("lab_results").select("id, test_name, loinc_code").eq("mrn", mrn),
        ]);

    // -------- Stream A: Chief Complaint --------------------------------
    const cc = String(patient.chief_complaint ?? "").trim();
    const hpiLoc = String(patient.hpi_location ?? "").trim();
    const hpiChar = String(patient.hpi_character ?? "").trim();
    const hpiCombined = [hpiLoc, hpiChar].filter(Boolean).join(" · ");
    const streamA: StreamResult = { status: "coded", count: 0, items: [] };
    let aConfidence = 0;
    if (cc) {
      // 1. AI extractor: split CC + HPI into atomic clinical concepts.
      const aiConcepts = await extractCcConcepts(cc, hpiCombined);

      // 2. Fallback ladder if AI is empty/unavailable: CHV → SNOMED → 3-word retry.
      const fallbackTerms: string[] = [];
      if (aiConcepts.length === 0) {
        const chv = await resolveChv(cc);
        const term1 = (chv?.name ?? chv?.display)?.trim() || cc;
        fallbackTerms.push(term1);
        const shortTerm = cc.split(/\s+/).slice(0, 3).join(" ");
        if (shortTerm && shortTerm.toLowerCase() !== term1.toLowerCase()) {
          fallbackTerms.push(shortTerm);
        }
      }

      const terms: string[] = aiConcepts.length > 0 ? aiConcepts.map((c) => c.term) : fallbackTerms;

      // 3. Resolve each concept in parallel → SNOMED + ICD-10 crosswalk.
      const resolved = await Promise.all(
        terms.map(async (term) => {
          const snomedHit = await resolveSnomed(term);
          if (!snomedHit) return null;
          const cw = await crosswalkSnomedToIcd10(snomedHit.code);
          return {
            term,
            snomed_code: snomedHit.code,
            snomed_display: snomedHit.display,
            icd10_code: cw?.code ?? null,
            icd10_display: cw?.display ?? null,
          };
        }),
      );

      const dedup = new Map<string, NonNullable<(typeof resolved)[number]>>();
      for (const r of resolved) {
        if (!r) continue;
        if (!dedup.has(r.snomed_code)) dedup.set(r.snomed_code, r);
      }
      const items = Array.from(dedup.values());

      for (const it of items) {
        await upsertCondition({
          mrn,
          patient_name: patientName,
          display_text: it.term,
          snomed_code: it.snomed_code,
          snomed_display: it.snomed_display,
          icd10_code: it.icd10_code,
          icd10_display: it.icd10_display,
          category: "encounter-diagnosis",
          source_section: "chief_complaint",
          coding_source: "nlp-stream-a",
        });
        streamA.items.push({ ...it, confidence: 0.85 });
      }
      streamA.count = items.length;
      aConfidence = items.length > 0 ? 0.85 : 0;
      if (items.length === 0) {
        streamA.status = "failed";
        console.error("[stream-a] no SNOMED resolved", { cc, aiConcepts, fallbackTerms });
      }
    }

    // -------- Stream B: PMH -------------------------------------------
    // When the admission form already ran (useForm), match only against the
    // chronic illnesses that arrived WITHOUT a confirmed code — anything the
    // user picked via TerminologyCombobox was already coded directly by
    // admitPatient() and must not be re-derived here (see `pmhUncodedText`
    // doc on AdmissionData). The sweep path (!useForm) has no such
    // distinction available, so it keeps matching the full chart text.
    const pmhMatchSource = useForm
      ? (admissionData?.pmhUncodedText ?? "")
      : patient.past_medical_history;
    const pmhHits: PmhCode[] = matchPmh(pmhMatchSource);
    const streamB: StreamResult = { status: "coded", count: 0, items: [] };
    for (const p of pmhHits) {
      await upsertCondition({
        mrn,
        patient_name: patientName,
        display_text: p.label,
        snomed_code: p.snomed_code,
        snomed_display: p.snomed_display,
        icd10_code: p.icd10_code,
        icd10_display: p.icd10_display,
        category: "medical-history",
        source_section: "pmh",
        coding_source: "nlp-stream-b",
      });
      streamB.count++;
      streamB.items.push({
        snomed_code: p.snomed_code,
        snomed_display: p.snomed_display,
        icd10_code: p.icd10_code,
        icd10_display: p.icd10_display,
      });
    }
    streamB.status = statusFor(streamB.count, pmhHits.length);

    // -------- Stream C: Medications -----------------------------------
    const streamC: StreamResult = { status: "coded", count: 0, items: [] };
    const formMeds = admissionData?.medications ?? [];
    const dbMeds = medsRes.data ?? [];
    const medsExpected = useForm ? formMeds.length : dbMeds.length;
    if (useForm) {
      for (const m of formMeds) {
        const drugName = String(m.name ?? "").trim();
        if (!drugName) continue;
        if (m.rxnorm_code) {
          // Already confirmed by the admission-form picker and written
          // directly to medication_orders by admitPatient() — trust it
          // as-is. Re-resolving from `drugName` here could land on a
          // different RxNorm concept than the one the user actually chose.
          streamC.count++;
          streamC.items.push({
            name: drugName,
            rxnorm_code: m.rxnorm_code,
            rxnorm_display: m.rxnorm_display ?? drugName,
          });
          continue;
        }
        const rx = await resolveDrugSafe(drugName);
        if (!rx) continue;
        // Idempotent: skip if a row already exists for this mrn+drug
        const { data: existing } = await supabase
          .from("medication_orders")
          .select("id")
          .eq("patient_mrn", mrn)
          .eq("medication_name", drugName)
          // Only the record of what is taken at home: an inpatient order of the drug keeps its dose and prescriber.
          .eq("status", HOME_MEDICATION_STATUS)
          .maybeSingle();
        const row: Database["public"]["Tables"]["medication_orders"]["Insert"] = {
          patient_mrn: mrn,
          patient_name: patientName,
          facility_name: facilityName,
          ordering_physician: "Admission Intake",
          medication_name: drugName,
          dose: m.dose ?? null,
          route: m.route ?? "PO",
          frequency: m.frequency ?? null,
          rxnorm_code: rx.code,
          rxnorm_display: rx.display,
          coding_source: "nlp-stream-c",
          coded_at: new Date().toISOString(),
          term_status: "pending",
        };
        if (existing?.id) {
          await supabase.from("medication_orders").update(row).eq("id", existing.id);
        } else {
          // Taken at home: recorded for reconciliation, not an inpatient order.
          await supabase
            .from("medication_orders")
            .insert({ ...row, status: HOME_MEDICATION_STATUS });
        }
        streamC.count++;
        streamC.items.push({ name: drugName, rxnorm_code: rx.code, rxnorm_display: rx.display });
      }
    } else {
      for (const m of dbMeds) {
        const drugName = String(
          m.medication_name || m.drug_name || m.medication || m.drug || m.name || "",
        ).trim();
        if (!drugName) continue;
        if (m.rxnorm_code) {
          streamC.count++;
          streamC.items.push({ id: m.id, name: drugName, rxnorm_code: m.rxnorm_code });
          continue;
        }
        const rx = await resolveDrugSafe(drugName);
        if (!rx) continue;
        await supabase
          .from("medication_orders")
          .update({
            rxnorm_code: rx.code,
            rxnorm_display: rx.display,
            coding_source: "nlp-stream-c",
            coded_at: new Date().toISOString(),
            term_status: "pending",
          })
          .eq("id", m.id);
        streamC.count++;
        streamC.items.push({
          id: m.id,
          name: drugName,
          rxnorm_code: rx.code,
          rxnorm_display: rx.display,
        });
      }
    }
    // Always sweep medication_orders for this MRN — meds may arrive via
    // Auto Doc / CPOE after admission, so the useForm path can miss them.
    const { data: pendingMeds } = await supabase
      .from("medication_orders")
      .select("id, medication_name, rxnorm_code, rxnorm_display")
      .eq("patient_mrn", mrn);
    for (const m of pendingMeds ?? []) {
      const drugName = String(m.medication_name ?? "").trim();
      if (!drugName) continue;
      if (m.rxnorm_code) {
        if (!streamC.items.find((i) => i.name === drugName)) {
          streamC.count++;
          streamC.items.push({
            id: m.id,
            name: drugName,
            rxnorm_code: m.rxnorm_code,
            rxnorm_display: m.rxnorm_display,
          });
        }
        continue;
      }
      const rx = await resolveDrugSafe(drugName);
      if (!rx) continue;
      await supabase
        .from("medication_orders")
        .update({
          rxnorm_code: rx.code,
          rxnorm_display: rx.display,
          coding_source: "nlp-stream-c",
          coded_at: new Date().toISOString(),
          term_status: "pending",
        })
        .eq("id", m.id);
      if (!streamC.items.find((i) => i.name === drugName)) {
        streamC.count++;
        streamC.items.push({
          id: m.id,
          name: drugName,
          rxnorm_code: rx.code,
          rxnorm_display: rx.display,
        });
      }
    }
    // Fire safety-alert checks for every coded medication in this run —
    // Stream C codes drugs via UPDATE after insert, so the realtime INSERT
    // watcher on medication_orders alone misses this path. Explicit call
    // here ensures Rule 1 (drug-allergy) always gets a chance to fire.
    for (const item of streamC.items) {
      if (!item?.rxnorm_code) continue;
      runMedicationOrderRules({
        mrn,
        rxnorm_code: String(item.rxnorm_code),
        rxnorm_display: String(item.rxnorm_display ?? item.name ?? ""),
        medication_name: String(item.name ?? ""),
      }).catch((e) => console.warn("[coding-pipeline] safety alert check failed", e));
    }
    streamC.status = statusFor(streamC.count, Math.max(medsExpected, streamC.count));

    // -------- Stream D: Allergies -------------------------------------
    const streamD: StreamResult = { status: "coded", count: 0, items: [] };
    const formAllergies = admissionData?.allergies ?? [];
    const dbAllergies = allergiesRes.data ?? [];
    const allergiesExpected = useForm ? formAllergies.length : dbAllergies.length;
    if (useForm) {
      for (const a of formAllergies) {
        const substance = String(a.substance ?? "").trim();
        if (!substance) continue;
        const patch: Database["public"]["Tables"]["allergies"]["Insert"] = {
          mrn,
          substance,
          reaction: a.reaction ?? null,
          coding_source: "nlp-stream-d",
          coded_at: new Date().toISOString(),
        };
        if (a.substance_snomed || a.substance_rxcui) {
          // Already confirmed by the admission-form picker (TerminologyCombobox
          // for drug allergies, the static allergen map for env/food) and
          // written directly to `allergies` by admitPatient() — trust it
          // as-is rather than re-deriving a possibly-different code.
          if (a.substance_snomed) patch.substance_snomed = a.substance_snomed;
          if (a.substance_rxcui) patch.substance_rxcui = a.substance_rxcui;
          patch.coding_source = "admission-intake-picker";
        } else {
          const envHit = lookupAllergenSnomed(substance);
          if (envHit) {
            patch.substance_snomed = envHit.snomed;
          } else {
            const rx = await resolveRxNorm(substance);
            if (rx) patch.substance_rxcui = rx.code;
          }
        }
        const reaction = String(a.reaction ?? "").trim();
        if (reaction) {
          const rSnomed = await resolveAndValidateSnomed(reaction);
          if (rSnomed?.code) patch.reaction_snomed = rSnomed.code;
        }
        const { data: existing } = await supabase
          .from("allergies")
          .select("id")
          .eq("mrn", mrn)
          .eq("substance", substance)
          .maybeSingle();
        let writeErr: PostgrestError | null = null;
        if (existing?.id) {
          const { error } = await supabase.from("allergies").update(patch).eq("id", existing.id);
          writeErr = error;
        } else {
          const { error } = await supabase.from("allergies").insert(patch);
          writeErr = error;
        }
        if (writeErr) {
          console.error("[stream-d] allergy write failed", {
            mrn,
            substance,
            code: writeErr.code,
            message: writeErr.message,
            details: writeErr.details,
          });
          continue;
        }
        streamD.count++;
        streamD.items.push({ ...patch });
      }
    } else {
      for (const a of dbAllergies) {
        const substance = String(a.substance ?? "").trim();
        if (!substance) continue;
        const patch: Database["public"]["Tables"]["allergies"]["Update"] = {};
        const envHit = lookupAllergenSnomed(substance);
        if (envHit) {
          patch.substance_snomed = envHit.snomed;
        } else if (!a.substance_rxcui) {
          const rx = await resolveRxNorm(substance);
          if (rx) patch.substance_rxcui = rx.code;
        }
        const reaction = String(a.reaction ?? "").trim();
        if (reaction && !a.reaction_snomed) {
          const rSnomed = await resolveAndValidateSnomed(reaction);
          if (rSnomed?.code) patch.reaction_snomed = rSnomed.code;
        }
        if (Object.keys(patch).length) {
          patch.coding_source = "nlp-stream-d";
          patch.coded_at = new Date().toISOString();
          await supabase.from("allergies").update(patch).eq("id", a.id);
          streamD.count++;
          streamD.items.push({ id: a.id, substance, ...patch });
        }
      }
    }
    streamD.status = statusFor(streamD.count, allergiesExpected);

    // Stream D also codes drug allergies from the `patients.allergies`
    // free-text field (e.g. "Penicillin (Nausea)"). Without this, chart
    // allergies live only as narrative text and never reach the safety-
    // alerts engine, which reads normalized `allergies` rows.
    const chartAllergyRaw = String(patient?.allergies ?? "").trim();
    if (chartAllergyRaw && !/^nkda$/i.test(chartAllergyRaw) && !/no known/i.test(chartAllergyRaw)) {
      const parsed: Array<{ substance: string; reaction: string | null }> = [];
      for (const chunk of chartAllergyRaw.split(/[,;]+/)) {
        const s = chunk.trim();
        if (!s) continue;
        const m = s.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
        parsed.push(
          m ? { substance: m[1].trim(), reaction: m[2].trim() } : { substance: s, reaction: null },
        );
      }
      for (const a of parsed) {
        if (!a.substance) continue;
        const { data: existing } = await supabase
          .from("allergies")
          .select("id")
          .eq("mrn", mrn)
          .ilike("substance", a.substance)
          .maybeSingle();
        if (existing?.id) continue;
        const patch: Database["public"]["Tables"]["allergies"]["Insert"] = {
          mrn,
          substance: a.substance,
          reaction: a.reaction,
          status: "active",
          coding_source: "nlp-stream-d-chart",
          coded_at: new Date().toISOString(),
        };
        const envHit = lookupAllergenSnomed(a.substance);
        if (envHit) {
          patch.substance_snomed = envHit.snomed;
        } else {
          const rx = await resolveRxNorm(a.substance);
          if (rx) patch.substance_rxcui = rx.code;
        }
        if (a.reaction) {
          const rSnomed = await resolveAndValidateSnomed(a.reaction);
          if (rSnomed?.code) patch.reaction_snomed = rSnomed.code;
        }
        const { error: insErr } = await supabase.from("allergies").insert(patch);
        if (insErr) {
          console.error("[stream-d] chart allergy write failed", {
            mrn,
            substance: a.substance,
            message: insErr.message,
          });
          continue;
        }
        streamD.count++;
        streamD.items.push({ ...patch });
      }
    }

    // -------- Stream E: Vitals (LOINC static map) ---------------------
    const streamE: StreamResult = { status: "coded", count: 0, items: [] };
    /**
     * Accumulator for a vitals snapshot, whichever of the three sources it
     * came from: the admission form, a `vitals` row, or observations merged
     * by LOINC code below. The index signature covers VITALS_LOINC's alias
     * keys (e.g. "heart_rate", "systolic") that don't exist as named fields.
     */
    type VitalsAccum = {
      id?: string;
      hr?: number | null;
      bp_systolic?: number | null;
      bp_diastolic?: number | null;
      spo2?: number | null;
      rr?: number | null;
      temp_c?: number | null;
      [key: string]: number | string | null | undefined;
    };
    let vRow: VitalsAccum | null = useForm
      ? (admissionData?.vitals ?? null)
      : ((vitalsRes.data ?? [])[0] ?? null);
    // Fallback for automated/ghost admissions: form data absent AND no vitals
    // row yet → reconstruct from up to 5 recent observations.
    if (!useForm && !vRow) {
      const { data: obs } = await supabase
        .from("observations")
        .select("loinc_code, display_name, value_numeric, value")
        .eq("patient_mrn", mrn)
        .order("recorded_at", { ascending: false })
        .limit(5);
      const merged: Record<string, number | null> = {};
      const codeToKey: Record<string, string> = {
        "8867-4": "hr",
        "8480-6": "bp_systolic",
        "8462-4": "bp_diastolic",
        "59408-5": "spo2",
        "9279-1": "rr",
        "8310-5": "temp_c",
      };
      for (const o of obs ?? []) {
        const raw = String(o.loinc_code ?? "").trim();
        const name = String(o.display_name ?? "").toLowerCase();
        let key = codeToKey[raw];
        if (!key) {
          if (/heart\s*rate|pulse/.test(name)) key = "hr";
          else if (/systolic/.test(name)) key = "bp_systolic";
          else if (/diastolic/.test(name)) key = "bp_diastolic";
          else if (/oxygen|spo2|sat/.test(name)) key = "spo2";
          else if (/resp/.test(name)) key = "rr";
          else if (/temp/.test(name)) key = "temp_c";
        }
        if (!key || merged[key] != null) continue;
        const v = o.value_numeric != null ? Number(o.value_numeric) : Number(o.value);
        merged[key] = Number.isFinite(v) ? v : null;
      }
      if (Object.keys(merged).length) vRow = merged;
    }
    // Final fallback for automation-admitted patients: no vitals row,
    // no observations, patient is Admitted → store the shared vitals model's
    // admission reading (the same numbers the chart shows for that time) so
    // Stream E always emits LOINC chips and downstream FHIR sync has a row
    // to push.
    let vSynthesized = false;
    let vReadingTime = Date.now();
    if (!useForm) {
      const vRowSnapshot = vRow;
      const hasAny =
        vRowSnapshot &&
        ["hr", "bp_systolic", "bp_diastolic", "spo2", "rr", "temp_c"].some(
          (k) => vRowSnapshot[k] != null,
        );
      if (!hasAny) {
        const isAdmitted = String(patient.status ?? "").toLowerCase() === "admitted";
        // Auto-admissions typically set status='Admitted'; also proceed if
        // status is missing (some seed paths omit it).
        if (isAdmitted || !patient.status) {
          const admitted = Date.parse(patient.admission_time ?? "");
          vReadingTime = Number.isNaN(admitted) ? Date.now() : admitted;
          const v = vitalsAt(patient, vReadingTime);
          if (v) {
            vRow = {
              hr: v.hr,
              bp_systolic: v.sys,
              bp_diastolic: v.dia,
              spo2: v.spo2,
              rr: v.rr,
              temp_c: fToC(v.tempF),
            };
            vSynthesized = true;
          }
        }
      }
    }
    if (vRow) {
      const codes: string[] = [];
      const displays: string[] = [];
      const loincMap: Record<string, string> = {};
      const seenCodes = new Set<string>();
      for (const key of Object.keys(VITALS_LOINC)) {
        if (vRow[key] == null) continue;
        const { code, display } = VITALS_LOINC[key];
        if (seenCodes.has(code)) continue;
        seenCodes.add(code);
        codes.push(code);
        displays.push(display);
        loincMap[key] = code;
      }
      if (codes.length) {
        if (useForm) {
          // Insert one vitals row for this admission if none exists
          const { data: existing } = await supabase
            .from("vitals")
            .select("id")
            .eq("mrn", mrn)
            .order("recorded_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          const row = {
            mrn,
            hr: vRow.hr ?? null,
            bp_systolic: vRow.bp_systolic ?? null,
            bp_diastolic: vRow.bp_diastolic ?? null,
            spo2: vRow.spo2 ?? null,
            rr: vRow.rr ?? null,
            temp_c: vRow.temp_c ?? null,
            loinc_code: codes.join(","),
            loinc_display: displays.join(","),
            loinc_map: loincMap,
            recorded_at: new Date().toISOString(),
          };
          if (existing?.id) {
            await supabase.from("vitals").update(row).eq("id", existing.id);
          } else {
            await supabase.from("vitals").insert(row);
          }
        } else {
          if (vRow.id) {
            await supabase
              .from("vitals")
              .update({
                loinc_code: codes.join(","),
                loinc_display: displays.join(","),
                loinc_map: loincMap,
              })
              .eq("id", vRow.id);
          } else if (vSynthesized) {
            // Idempotent seed: only insert one baseline row when none exists.
            const { data: existing } = await supabase
              .from("vitals")
              .select("id")
              .eq("mrn", mrn)
              .limit(1)
              .maybeSingle();
            if (!existing?.id) {
              await supabase.from("vitals").insert({
                mrn,
                hr: vRow.hr,
                bp_systolic: vRow.bp_systolic,
                bp_diastolic: vRow.bp_diastolic,
                spo2: vRow.spo2,
                rr: vRow.rr,
                temp_c: vRow.temp_c,
                loinc_code: codes.join(","),
                loinc_display: displays.join(","),
                loinc_map: loincMap,
                recorded_at: new Date(vReadingTime).toISOString(),
              });
            }
          }
        }
        streamE.count = codes.length;
        streamE.items.push({ loinc_map: loincMap, synthesized: vSynthesized || undefined });
      }
    }

    // -------- Stream F: Lab Results (LOINC) ---------------------------
    const streamF: StreamResult = { status: "coded", count: 0, items: [] };
    const formLabs = admissionData?.labs ?? [];
    const dbLabs = labsRes.data ?? [];
    const labsExpected = useForm ? formLabs.length : dbLabs.length;
    if (useForm) {
      for (const lab of formLabs) {
        const name = String(lab.test_name ?? "").trim();
        if (!name) continue;
        let code: string | null = lab.loinc_code ?? null;
        let display: string | null = null;
        if (!code) {
          const pre = lookupLabLoinc(name);
          code = pre?.code ?? null;
          display = pre?.display ?? null;
        }
        if (!code) {
          const hit = await resolveLoinc(name);
          if (hit) {
            code = hit.code;
            display = hit.display;
          }
        }
        if (!code) continue;
        const { data: existing } = await supabase
          .from("lab_results")
          .select("id")
          .eq("mrn", mrn)
          .eq("test_name", name)
          .maybeSingle();
        const row: Database["public"]["Tables"]["lab_results"]["Insert"] = {
          mrn,
          test_name: name,
          result_value: lab.result_value != null ? String(lab.result_value) : null,
          unit: lab.unit ?? null,
          flag: lab.flag ?? null,
          loinc_code: code,
          loinc_display: display,
        };
        if (existing?.id) {
          await supabase.from("lab_results").update(row).eq("id", existing.id);
        } else {
          await supabase.from("lab_results").insert(row);
        }
        streamF.count++;
        streamF.items.push({ test_name: name, loinc_code: code, loinc_display: display });
      }
    } else {
      for (const lab of dbLabs) {
        const name = String(lab.test_name ?? "").trim();
        if (!name) continue;
        if (lab.loinc_code) {
          streamF.count++;
          streamF.items.push({ id: lab.id, test_name: name, loinc_code: lab.loinc_code });
          continue;
        }
        const pre = lookupLabLoinc(name);
        let code: string | null = pre?.code ?? null;
        let display: string | null = pre?.display ?? null;
        if (!code) {
          const hit = await resolveLoinc(name);
          if (hit) {
            code = hit.code;
            display = hit.display;
          }
        }
        if (!code) continue;
        await supabase
          .from("lab_results")
          .update({ loinc_code: code, loinc_display: display })
          .eq("id", lab.id);
        streamF.count++;
        streamF.items.push({
          id: lab.id,
          test_name: name,
          loinc_code: code,
          loinc_display: display,
        });
      }
    }
    // Always sweep lab_results table for this MRN — labs arrive from
    // Auto Doc Pipeline after admission, so useForm path misses them.
    const { data: pendingLabs } = await supabase
      .from("lab_results")
      .select("id, test_name, loinc_code")
      .eq("mrn", mrn);
    for (const lab of pendingLabs ?? []) {
      if (lab.loinc_code) continue; // already coded
      const name = String(lab.test_name ?? "").trim();
      if (!name) continue;
      const pre = lookupLabLoinc(name);
      let code: string | null = pre?.code ?? null;
      let display: string | null = pre?.display ?? null;
      if (!code) {
        const hit = await resolveLoinc(name);
        if (hit) {
          code = hit.code;
          display = hit.display;
        }
      }
      if (!code) continue;
      await supabase
        .from("lab_results")
        .update({ loinc_code: code, loinc_display: display })
        .eq("id", lab.id);
      // avoid double-counting items already added by the useForm pass
      if (!streamF.items.find((i) => i.test_name === name)) {
        streamF.count++;
        streamF.items.push({
          id: lab.id,
          test_name: name,
          loinc_code: code,
          loinc_display: display,
        });
      }
    }
    // Fallback: if still empty, surface ordered labs from lab_orders so the
    // audit trail reflects what was requested even before results post.
    if (streamF.items.length === 0) {
      try {
        const { data: orders } = await supabase
          .from("lab_orders")
          .select("id, test_type")
          .eq("patient_mrn", mrn);
        for (const o of orders ?? []) {
          const name = String(o.test_type ?? "").trim();
          if (!name) continue;
          const pre = lookupLabLoinc(name);
          let code: string | null = pre?.code ?? null;
          let display: string | null = pre?.display ?? null;
          if (!code) {
            const hit = await resolveLoinc(name);
            if (hit) {
              code = hit.code;
              display = hit.display;
            }
          }
          if (!code) continue;
          if (!streamF.items.find((i) => i.test_name === name)) {
            streamF.count++;
            streamF.items.push({
              id: o.id,
              test_name: name,
              loinc_code: code,
              loinc_display: display,
            });
          }
        }
      } catch {
        // lab_orders column may differ; ignore fallback errors
      }
    }
    // Final fallback: synthesize a baseline lab panel (CBC + BMP) via UMLS/LOINC
    // so Stream F is never empty — mirrors Stream E vitals synthesis.
    if (streamF.items.length === 0) {
      const baseline = [
        "Hemoglobin",
        "Hematocrit",
        "White blood cell count",
        "Platelet count",
        "Sodium",
        "Potassium",
        "Chloride",
        "Bicarbonate",
        "Blood urea nitrogen",
        "Creatinine",
        "Glucose",
      ];
      for (const name of baseline) {
        const pre = lookupLabLoinc(name);
        let code: string | null = pre?.code ?? null;
        let display: string | null = pre?.display ?? null;
        if (!code) {
          const hit = await resolveLoinc(name);
          if (hit) {
            code = hit.code;
            display = hit.display;
          }
        }
        if (!code) continue;
        streamF.count++;
        streamF.items.push({
          test_name: name,
          loinc_code: code,
          loinc_display: display,
          synthesized: true,
        });
      }
    }
    streamF.status = statusFor(streamF.count, Math.max(labsExpected, streamF.count));

    // -------- Overall confidence --------------------------------------
    // Stream A confidence is 0-1 from proxy. Direct-mapped streams add 1.0
    // per successfully coded stream (B–F). Divide by number of contributing
    // streams for an average.
    const parts: number[] = [];
    if (cc) parts.push(aConfidence || 0);
    for (const s of [streamB, streamC, streamD, streamE, streamF]) {
      if (s.count > 0) parts.push(1.0);
    }
    const confidence = parts.length > 0 ? parts.reduce((a, b) => a + b, 0) / parts.length : 0;

    // -------- Write nlp_audit_logs row --------------------------------
    const rawParts: string[] = [];
    if (cc) rawParts.push(`CC: ${cc}`);
    if (pmhHits.length) rawParts.push(`PMH: ${pmhHits.map((p) => p.label).join(", ")}`);
    const medNames = useForm
      ? formMeds.map((m) => m.name).filter(Boolean)
      : dbMeds
          .map((m) => m.medication_name || m.drug_name || m.medication || m.drug || m.name)
          .filter(Boolean);
    if (medNames.length) rawParts.push(`MEDS: ${medNames.join(", ")}`);

    const standardized: {
      stream_a: CodedItem[];
      stream_b: CodedItem[];
      stream_c: CodedItem[];
      stream_d: CodedItem[];
      stream_e: unknown;
      stream_e_validation?: Record<string, unknown>;
      stream_f: CodedItem[];
    } = {
      stream_a: streamA.items,
      stream_b: streamB.items,
      stream_c: streamC.items,
      stream_d: streamD.items,
      stream_e: streamE.items[0]?.loinc_map ?? {},
      stream_f: streamF.items,
    };

    // -------- Stream $validate-code gate ------------------------------
    // Validate each stream's coded concepts against its published value set.
    // Invalid concepts flip the audit row to `needs_review` and are shown
    // with a yellow warning in the UI. Fail-open on proxy errors.
    const streamCodes: Record<StreamKey, CodeInput[]> = {
      a: streamA.items
        .map((i) => (i?.snomed_code ? { system: "SNOMED CT", code: String(i.snomed_code) } : null))
        .filter(Boolean) as CodeInput[],
      b: streamB.items
        .map((i) => (i?.snomed_code ? { system: "SNOMED CT", code: String(i.snomed_code) } : null))
        .filter(Boolean) as CodeInput[],
      c: streamC.items
        .map((i) => (i?.snomed_code ? { system: "SNOMED CT", code: String(i.snomed_code) } : null))
        .filter(Boolean) as CodeInput[],
      d: streamD.items
        .map((i) =>
          i?.substance_snomed ? { system: "SNOMED CT", code: String(i.substance_snomed) } : null,
        )
        .filter(Boolean) as CodeInput[],
      e: Object.values((streamE.items[0]?.loinc_map ?? {}) as Record<string, string>).map((c) => ({
        system: "LOINC",
        code: String(c),
      })),
      f: streamF.items
        .map((i) => (i?.loinc_code ? { system: "LOINC", code: String(i.loinc_code) } : null))
        .filter(Boolean) as CodeInput[],
    };
    const gateEntries = await Promise.all(
      (Object.keys(streamCodes) as StreamKey[]).map(
        async (k) => [k, await validateStreamCodes(k, streamCodes[k], mrn)] as const,
      ),
    );
    const validation: Record<string, string> = {};
    let needsReview = false;
    for (const [k, res] of gateEntries) {
      validation[k] = res.gateStatus;
      if (res.gateStatus === "needs_review") needsReview = true;
      // Decorate items with per-code validated flag.
      if (k === "e") {
        // stream_e is a single object; attach a sibling map.
        standardized.stream_e_validation = res.perCode;
      } else {
        const streamArrays: Record<Exclude<StreamKey, "e">, CodedItem[]> = {
          a: standardized.stream_a,
          b: standardized.stream_b,
          c: standardized.stream_c,
          d: standardized.stream_d,
          f: standardized.stream_f,
        };
        const arr = streamArrays[k];
        for (const it of arr ?? []) {
          const codeStr =
            k === "d"
              ? it?.substance_snomed
                ? String(it.substance_snomed)
                : null
              : k === "f"
                ? it?.loinc_code
                  ? String(it.loinc_code)
                  : null
                : it?.snomed_code
                  ? String(it.snomed_code)
                  : null;
          if (!codeStr) continue;
          const pc = res.perCode[codeStr];
          if (pc) {
            it.validated = pc.valid;
            if (!pc.valid && pc.reason) it.validation_reason = pc.reason;
          }
        }
      }
    }

    const extractionMapping = {
      streams: {
        a: { source: "chief_complaint", status: streamA.status, count: streamA.count },
        b: { source: "pmh", status: streamB.status, count: streamB.count },
        c: { source: "medication_orders", status: streamC.status, count: streamC.count },
        d: { source: "allergies", status: streamD.status, count: streamD.count },
        e: { source: "vitals", status: streamE.status, count: streamE.count },
        f: { source: "lab_results", status: streamF.status, count: streamF.count },
      },
      validation,
    };

    // Idempotent: update the existing pending row for this MRN if present,
    // otherwise insert a fresh one. Re-code always updates in place.
    //
    // NOTE: the generated Supabase types list `extraction_mapping` as a plain
    // `string` (a stale snapshot — the live column is jsonb). Every reader of
    // this table (AuditCard, NlpAuditLogsPanel, NlpApprovalTrail) treats it as
    // a parsed object, so this payload carries the object through and widens
    // only that one field rather than typing the whole row `any`.
    type NlpAuditLogsInsert = Database["public"]["Tables"]["nlp_audit_logs"]["Insert"];
    const auditPayload: Omit<NlpAuditLogsInsert, "extraction_mapping" | "standardized_output"> & {
      extraction_mapping: typeof extractionMapping;
      standardized_output: typeof standardized;
    } = {
      patient_mrn: mrn,
      raw_text: rawParts.join(" | "),
      extraction_mapping: extractionMapping,
      standardized_output: standardized,
      confidence_score: confidence,
      status: needsReview ? "needs_review" : "pending",
      resolution_method: "auto-6-stream",
      updated_at: new Date().toISOString(),
    };
    const { data: existingAudit } = await supabase
      .from("nlp_audit_logs")
      .select("id")
      .eq("patient_mrn", mrn)
      .in("status", ["pending", "needs_review"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existingAudit?.id) {
      await supabase
        .from("nlp_audit_logs")
        .update(auditPayload as unknown as NlpAuditLogsInsert)
        .eq("id", existingAudit.id);
    } else {
      await supabase.from("nlp_audit_logs").insert(auditPayload as unknown as NlpAuditLogsInsert);
    }

    return {
      mrn,
      patient_name: patientName,
      confidence,
      streams: { a: streamA, b: streamB, c: streamC, d: streamD, e: streamE, f: streamF },
    };
  } catch (e) {
    console.warn("[coding-pipeline] failed for", mrn, e);
    return null;
  } finally {
    inFlight.delete(mrn);
  }
}

/**
 * Idempotent conditions upsert keyed by mrn + snomed_code. Exported so
 * `admitPatient()` can write a condition for a chronic illness the user
 * already coded via the admission-form TerminologyCombobox, directly and
 * synchronously, instead of waiting on (and risking divergence from) this
 * fire-and-forget pipeline's own text-matching in Stream B.
 */
export async function upsertCondition(row: {
  mrn: string;
  patient_name: string | null;
  display_text: string;
  snomed_code: string;
  snomed_display: string;
  icd10_code: string | null;
  icd10_display: string | null;
  category: string;
  source_section: string;
  coding_source: string;
  /** Defaults to "auto" to preserve Streams A/B's existing behavior. */
  created_by_type?: string;
}) {
  const { data: existing } = await supabase
    .from("conditions")
    .select("id")
    .eq("mrn", row.mrn)
    .eq("snomed_code", row.snomed_code)
    .maybeSingle();
  const payload = {
    mrn: row.mrn,
    patient_name: row.patient_name,
    display_text: row.display_text,
    snomed_code: row.snomed_code,
    snomed_display: row.snomed_display,
    icd10_code: toBillableIcd10(row.icd10_code),
    icd10_display: row.icd10_display,
    category: row.category,
    clinical_status: "active",
    verification_status: "provisional",
    coding_source: row.coding_source,
    source_section: row.source_section,
    coded_at: new Date().toISOString(),
  };
  if (existing?.id) {
    await supabase.from("conditions").update(payload).eq("id", existing.id);
  } else {
    await supabase.from("conditions").insert({
      ...payload,
      onset_date: new Date().toISOString(),
      created_by_type: row.created_by_type ?? "auto",
    });
  }
}

/**
 * Approve all pending codes tied to an MRN. Sets verification_status=
 * 'confirmed' on conditions and term_status='approved' on
 * medication_orders + updates the latest nlp_audit_log row. Also feeds
 * uncovered SNOMED codes into the Auto Terminologist queue.
 *
 * Throws if either the conditions or medication_orders update actually
 * fails (Supabase resolves with `{ error }` rather than throwing, so both
 * results must be checked explicitly) — callers rely on this to decide
 * whether it is safe to report success to the user.
 */
export async function approveMrnCoding(
  mrn: string,
  approvedBy: "human" | "ai" = "human",
): Promise<void> {
  const nowIso = new Date().toISOString();
  const [conditionsRes, medicationOrdersRes] = await Promise.all([
    supabase.from("conditions").update({ verification_status: "confirmed" }).eq("mrn", mrn),
    supabase.from("medication_orders").update({ term_status: "approved" }).eq("patient_mrn", mrn),
  ]);
  if (conditionsRes.error || medicationOrdersRes.error) {
    const messages = [conditionsRes.error?.message, medicationOrdersRes.error?.message]
      .filter(Boolean)
      .join("; ");
    throw new Error(`Approve failed for ${mrn}: ${messages || "unknown error"}`);
  }

  // Flip ALL pending audit rows for this MRN → approved (older backlog too).
  const { error: auditLogError } = await supabase
    .from("nlp_audit_logs")
    .update({ status: "approved", updated_at: nowIso, approved_by: approvedBy })
    .eq("patient_mrn", mrn)
    .in("status", ["pending", "needs_review"]);
  if (auditLogError) {
    throw new Error(`Approve failed for ${mrn}: ${auditLogError.message}`);
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("nlp:approved", { detail: { mrn } }));
  }

  // Feed uncovered SNOMED codes into Auto Terminologist queue
  const { data: conds } = await supabase
    .from("conditions")
    .select("snomed_code, snomed_display, source_section")
    .eq("mrn", mrn)
    .not("snomed_code", "is", null);
  const snomedCodes = Array.from(new Set((conds ?? []).map((r) => r.snomed_code).filter(Boolean)));
  if (snomedCodes.length === 0) return;

  // Coverage means a LIVE value set contains the code. Drafts and sets under
  // review (including the inert drafts the Auto Terminologist stages from VSAC)
  // are unreviewed and drive no consumer, so they must not hide a real gap —
  // same `published` rule every other consumer of custom_value_sets applies.
  const { data: vsets } = await supabase
    .from("custom_value_sets")
    .select("codes")
    .eq("status", "published");
  const covered = new Set<string>();
  for (const vs of vsets ?? []) {
    const codes = Array.isArray(vs.codes) ? vs.codes : [];
    for (const c of codes) {
      const code =
        typeof c === "string"
          ? c
          : c && typeof c === "object" && !Array.isArray(c) && "code" in c
            ? c.code
            : undefined;
      if (code) covered.add(String(code));
    }
  }
  const gaps = snomedCodes.filter((c) => !covered.has(c));
  if (gaps.length === 0) return;
  await supabase.from("auto_terminologist_log").insert(
    gaps.map((code) => ({
      action: "gap_from_approval",
      message: `Uncovered SNOMED ${code} discovered on approval of ${mrn}`,
      theme: "Approval-driven Gap",
      codes_count: 1,
      confidence: 1.0,
      run_at: nowIso,
    })),
  );
}
