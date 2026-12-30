import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { appointmentStatusLabel } from "@/lib/appointment-booking";
import { cn } from "@/lib/utils";

export type Appointment = Pick<
  Database["public"]["Tables"]["fhir_appointments"]["Row"],
  | "id"
  | "patient_mrn"
  | "patient_name"
  | "practitioner_name"
  | "service_type"
  | "description"
  | "start_time"
  | "end_time"
  | "status"
  | "comment"
  | "origin"
  | "accepted_by"
>;
export const APPOINTMENT_COLUMNS =
  "id,patient_mrn,patient_name,practitioner_name,service_type,description,start_time,end_time,status,comment,origin,accepted_by";

/** Asked for by the patient, and not yet confirmed by the desk. */
export const isRequest = (status: string) => status === "proposed" || status === "pending";
/** Over: seen, cancelled or not come. */
export const CLOSED_STATUSES = ["fulfilled", "cancelled", "noshow"];

/** Only a request that waits for the desk is coloured; the word says the same. */
export function AppointmentStatus({ status }: { status: string }) {
  return (
    <span
      className={cn(
        isRequest(status) && "font-semibold text-warning",
        CLOSED_STATUSES.includes(status) && "text-ink-3",
      )}
    >
      {appointmentStatusLabel(status)}
    </span>
  );
}

/** Where an appointment came from. A filled-in sample must not read as one that a person at the desk entered. */
export function bookedBy(a: Pick<Appointment, "accepted_by" | "origin">): string {
  if (a.accepted_by) return "Accepted automatically";
  return (
    {
      recall: "Recall",
      myspehr: "Patient portal",
      "reception-auto-fill": "Sample data, not reviewed",
      reception: "Desk",
    }[a.origin ?? ""] ?? "Not recorded"
  );
}

// Both only change the row: the database sends the change on to other systems by itself.

export async function setAppointmentStatus(id: string, status: string): Promise<boolean> {
  const { error } = await supabase.from("fhir_appointments").update({ status }).eq("id", id);
  if (error) toast.error("The appointment was not changed", { description: error.message });
  else toast.success(`Appointment: ${appointmentStatusLabel(status).toLowerCase()}`);
  return !error;
}

/** A moved appointment is confirmed by moving it. */
export async function moveAppointment(id: string, start: string, end: string): Promise<boolean> {
  const { error } = await supabase
    .from("fhir_appointments")
    .update({ start_time: start, end_time: end, status: "booked" })
    .eq("id", id);
  if (error) toast.error("The appointment was not moved", { description: error.message });
  else toast.success("Appointment moved");
  return !error;
}
