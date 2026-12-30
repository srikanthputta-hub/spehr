/** The physician's patients: everyone admitted to the facility, in bed order. */
import { supabase } from "@/integrations/supabase/client";
import { useLiveRead } from "@/hooks/useWorklists";
import type { BoardPatient } from "@/hooks/useBoardAlerts";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import type { ChartedAllergy } from "@/lib/allergies";
import type { OrderPatient } from "@/lib/order-placement";

const COLUMNS =
  "mrn, first_name, last_name, age, gender, room, code_status, chief_complaint, diagnosis, hr, bp_systolic, bp_diastolic, spo2, rr, temp, admission_time, allergies, environmental_allergies, facility_name, status, assigned_department, unread_labs_alert, snomed_codes";

async function loadCensus(facility: string) {
  const { data, error } = await supabase
    .from("patients")
    .select(COLUMNS)
    .eq("status", "Admitted")
    .eq("facility_name", facility);
  if (error) throw new Error(error.message);
  const patients = (data ?? []).sort((a, b) =>
    (a.room ?? "").localeCompare(b.room ?? "", undefined, { numeric: true }),
  );
  const mrns = patients.map((p) => p.mrn);
  // An allergy list that was not read stays null: it must not look like an empty one.
  let charted: (ChartedAllergy & { mrn: string | null })[] | null = [];
  if (mrns.length) {
    const read = await supabase
      .from("allergies")
      .select("mrn, substance, reaction")
      .eq("status", "active")
      .in("mrn", mrns);
    charted = read.error ? null : read.data;
  }
  return { patients, charted };
}

export type CensusPatient = Awaited<ReturnType<typeof loadCensus>>["patients"][number];

export const usePhysicianCensus = (facility: string) =>
  useLiveRead(`physician-census:${facility}`, () => loadCensus(facility), ["patients"]);

export const fullName = (p: Pick<CensusPatient, "first_name" | "last_name" | "mrn">) =>
  [p.first_name, p.last_name].filter(Boolean).join(" ") || p.mrn;

export const boardPatient = (p: CensusPatient): BoardPatient => ({
  mrn: p.mrn,
  chief_complaint: presentingComplaint(p.chief_complaint),
  diagnosis: p.diagnosis,
  vitals: p,
});

export const orderPatient = (p: CensusPatient, facility: string): OrderPatient => ({
  mrn: p.mrn,
  name: fullName(p),
  facility: p.facility_name ?? facility,
  indication: p.diagnosis || p.chief_complaint,
});
