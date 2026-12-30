import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { snomedByCpt, type ImagingOrder } from "@/lib/imaging-codes";
import type { InvoiceRow } from "@/lib/invoices";
import type { AccountPatient } from "./useInvoices";

export interface ChargeItemRow {
  id: string;
  charge_code: string;
  code_system: string;
  description: string;
  quantity: number;
  unit_price: number;
  amount: number;
}

export interface BilledPatient extends AccountPatient {
  age: number | null;
  gender: string | null;
  room: string | null;
  address: string | null;
  insurance_policy_number: string | null;
}

export interface InvoiceDetail {
  patient: BilledPatient | null;
  patientError?: string;
  items: ChargeItemRow[];
  itemsError?: string;
  /** The SNOMED codes an imaging charge was ordered as, by its CPT code. */
  snomed: Map<string, string[]>;
}

export async function loadInvoice(id: string, mrn: string): Promise<InvoiceDetail> {
  const none = { data: null, error: DATABASE_TIMEOUT };
  const [charges, patient, imaging] = await fetchWithTimeout(async () => {
    const [c, p, r] = await Promise.all([
      supabase
        .from("fhir_charge_items")
        .select("id,charge_code,code_system,description,quantity,unit_price,amount")
        .eq("invoice_id", id)
        .order("created_at", { ascending: true }),
      supabase
        .from("patients")
        .select(
          "name,first_name,last_name,age,gender,room,address,insurance_provider,insurance_policy_number,chief_complaint,diagnosis,admission_time,discharge_time",
        )
        .eq("mrn", mrn)
        .maybeSingle(),
      supabase
        .from("radiology_orders")
        .select("snomed_code,exam_type,contrast,report_text,impression")
        .eq("patient_mrn", mrn),
    ]);
    return [
      { data: c.data, error: c.error },
      { data: p.data, error: p.error },
      { data: r.data, error: r.error },
    ];
  }, [none, none, none]);
  return {
    patient: (patient.data ?? null) as BilledPatient | null,
    patientError: patient.error?.message,
    items: (charges.data ?? []) as ChargeItemRow[],
    itemsError: charges.error?.message,
    snomed: snomedByCpt((imaging.data ?? []) as ImagingOrder[]),
  };
}

/** "82947", or "CPT 82947": an internal code needs no code system. */
export const chargeCode = (c: ChargeItemRow) =>
  c.code_system === "internal" ? c.charge_code : `${c.code_system} ${c.charge_code}`;

export const primaryDiagnosis = (i: InvoiceRow) =>
  [i.primary_diagnosis_icd10, i.primary_diagnosis_display].filter(Boolean).join(" ") || "Not coded";
