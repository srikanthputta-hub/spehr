import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import {
  APPT_DURATIONS,
  APPT_STATUSES,
  DEFAULT_APPT_MINUTES,
  appointmentStatusLabel,
  endFromDuration,
  fromTimeInput,
  nextQuarterHour,
  toTimeInput,
} from "@/lib/appointment-booking";
import { formatDate, formatDateTime } from "@/lib/format";
import { physiciansFor } from "@/lib/medical-staff";
import { Field, Select } from "./fields";
import { PatientSearch } from "./PatientSearch";

const SERVICE_TYPES = [
  "Outpatient Visit",
  "Follow-up Consultation",
  "Annual Physical",
  "Specialist Consultation",
  "Lab Review",
  "Imaging Review",
];
const REASONS = [
  "Routine follow-up after recent admission",
  "Medication reconciliation and review",
  "Post-discharge wellness check",
  "Chronic condition management",
  "Lab results review",
];
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)];
const fullName = (p: { first_name: string | null; last_name: string | null }) =>
  `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim();

/** Saves the appointment. Gives back why it could not be saved, or null. */
async function book(
  facility: string,
  a: {
    patient_name: string;
    patient_mrn: string | null;
    practitioner_name: string | null;
    service_type: string | null;
    description: string | null;
    start_time: string;
    end_time: string;
    status: string;
    comment: string | null;
    origin: string;
  },
): Promise<string | null> {
  // The database gives the row its lasting id for other systems and sends it on; nothing is sent from here.
  const { data: saved, error } = await supabase
    .from("fhir_appointments")
    .insert({ facility_name: facility, ...a })
    .select()
    .maybeSingle();
  if (error) return error.message;

  const id = saved?.fhir_id ?? `appt-${saved?.id}`;
  const participant = (actor: Record<string, Json | undefined>) => ({
    actor,
    required: "required",
    status: "accepted",
  });
  // A copy under the same id, so that the patient portal shows the appointment before the next exchange.
  try {
    await supabase.rpc("persist_fhir_resource", {
      _resource_type: "Appointment",
      _resource_id: id,
      _mrn: a.patient_mrn ?? "",
      _payload: {
        resourceType: "Appointment",
        id,
        status: a.status,
        serviceType: a.service_type ? [{ text: a.service_type }] : undefined,
        description: a.description ?? undefined,
        start: a.start_time,
        end: a.end_time,
        comment: a.comment ?? undefined,
        participant: [
          participant({
            reference: a.patient_mrn ? `Patient/${a.patient_mrn}` : undefined,
            identifier: a.patient_mrn
              ? { system: "http://spehr.local/mrn", value: a.patient_mrn }
              : undefined,
            display: a.patient_name,
          }),
          ...(a.practitioner_name ? [participant({ display: a.practitioner_name })] : []),
        ],
      },
      _source: "reception-booking",
      _origin: "human",
    });
  } catch {
    /* the appointment itself is saved */
  }
  return null;
}

/** The booking form. */
export function BookAppointment({
  facility,
  start,
  provider = "",
  onClose,
  onBooked,
}: {
  facility: string;
  /** The time and provider of the slot that was clicked. */
  start?: string;
  provider?: string;
  onClose: () => void;
  onBooked: (startIso: string) => void;
}) {
  const [form, setForm] = useState({
    patient_name: "",
    patient_mrn: "",
    patient_dob: "",
    practitioner_name: provider,
    service_type: "Outpatient Visit",
    description: "",
    start_time: toTimeInput(start ? new Date(start) : nextQuarterHour(new Date())),
    status: "booked",
    comment: "",
  });
  const [minutes, setMinutes] = useState(DEFAULT_APPT_MINUTES);
  // The provider, service and reason are sample data until somebody changes one of them. This is saved with the
  // appointment, so that it never reads as one that a person entered.
  const [sample, setSample] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const endTime = endFromDuration(form.start_time, minutes);
  // The facility's own physicians, and consultants who serve the whole network.
  const physicians = physiciansFor(facility);
  const set = (change: Partial<typeof form>) => setForm((f) => ({ ...f, ...change }));

  const fillSample = async () => {
    setBusy(true);
    const { data, error } = await supabase
      .from("patients")
      .select("mrn, first_name, last_name, dob")
      .eq("facility_name", facility)
      .not("mrn", "is", null)
      .order("admission_time", { ascending: false, nullsFirst: false })
      .limit(50);
    setBusy(false);
    const patients = (data ?? []).filter((p) => p.mrn);
    if (error || patients.length === 0) {
      toast.error("No sample data", {
        description: error?.message ?? `No patients at ${facility} yet.`,
      });
      return;
    }
    const p = pick(patients);
    const at = new Date(Date.now() + (1 + Math.floor(Math.random() * 14)) * 86_400_000);
    at.setUTCHours(9 + Math.floor(Math.random() * 8), pick([0, 15, 30, 45]), 0, 0);
    setForm({
      patient_name: fullName(p),
      patient_mrn: p.mrn,
      patient_dob: p.dob ?? "",
      practitioner_name: pick(physicians).name,
      service_type: pick(SERVICE_TYPES),
      description: pick(REASONS),
      start_time: toTimeInput(at),
      status: "booked",
      comment: "",
    });
    setMinutes(DEFAULT_APPT_MINUTES);
    setSample(true);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = form.patient_name.trim();
    if (!name) return setProblem("The patient's name is required.");
    if (!endTime) return setProblem("A start time is required.");
    setProblem(null);
    setBusy(true);
    const startIso = fromTimeInput(form.start_time);
    const failed = await book(facility, {
      patient_name: name,
      patient_mrn: form.patient_mrn.trim() || null,
      practitioner_name: form.practitioner_name.trim() || null,
      service_type: form.service_type.trim() || null,
      description: form.description.trim() || null,
      start_time: startIso,
      end_time: fromTimeInput(endTime),
      status: form.status,
      comment: form.comment.trim() || null,
      origin: sample ? "reception-auto-fill" : "reception",
    });
    setBusy(false);
    if (failed) return setProblem(`The appointment was not booked: ${failed}`);
    toast.success(`Appointment booked for ${name}`);
    onBooked(startIso);
  };

  return (
    <ModalDialog
      title="Book appointment"
      description={`${facility}. Times are UTC.`}
      size="xl"
      onClose={onClose}
      onSubmit={(e) => void submit(e)}
      footer={
        <>
          <Button
            type="button"
            variant="ghost"
            className="mr-auto"
            onClick={() => void fillSample()}
            disabled={busy}
            title="Fills the form with a patient of this facility and made-up details"
          >
            Fill sample data
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            Book appointment
          </Button>
        </>
      }
    >
      <div className="grid gap-x-3 gap-y-2 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <PatientSearch
            none="Enter the name below to book a new patient."
            facility={facility}
            onChoose={(p) =>
              set({
                patient_mrn: p.mrn,
                patient_name: fullName(p) || p.name || "",
                patient_dob: p.dob ?? "",
              })
            }
          />
        </div>
        <Field
          label="Patient name"
          required
          // To check that this is the person at the desk; it is not saved with the appointment.
          hint={form.patient_dob && `Born ${formatDate(form.patient_dob)}`}
        >
          <Input
            value={form.patient_name}
            onChange={(e) => set({ patient_name: e.target.value, patient_dob: "" })}
            aria-required
            placeholder="First and last name"
          />
        </Field>
        <Field label="MRN">
          <Input
            value={form.patient_mrn}
            onChange={(e) => set({ patient_mrn: e.target.value, patient_dob: "" })}
            placeholder="Filled by the search"
          />
        </Field>
        <Field label="Provider" className="sm:col-span-2">
          <Select
            value={form.practitioner_name}
            onChange={(e) => {
              set({ practitioner_name: e.target.value });
              setSample(false);
            }}
          >
            <option value="">Not assigned</option>
            {provider && !physicians.some((p) => p.name === provider) && (
              <option value={provider}>{provider}</option>
            )}
            {physicians.map((p) => (
              <option key={`${p.facility}|${p.name}`} value={p.name}>
                {p.name}, {p.specialty}
                {p.facility === facility ? "" : ` (${p.facility})`}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Start" required>
          <Input
            type="datetime-local"
            value={form.start_time}
            onChange={(e) => set({ start_time: e.target.value })}
            aria-required
          />
        </Field>
        <Field
          label="Duration"
          hint={
            <span data-testid="appt-end">
              Ends {endTime ? formatDateTime(fromTimeInput(endTime)) : "—"}
            </span>
          }
        >
          <Select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {APPT_DURATIONS.map((m) => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Visit">
          <Input
            value={form.service_type}
            onChange={(e) => {
              set({ service_type: e.target.value });
              setSample(false);
            }}
            list="visit-types"
          />
        </Field>
        <Field label="Status">
          <Select value={form.status} onChange={(e) => set({ status: e.target.value })}>
            {APPT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {appointmentStatusLabel(s)}
              </option>
            ))}
          </Select>
        </Field>
        <datalist id="visit-types">
          {SERVICE_TYPES.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <Field label="Reason" className="sm:col-span-2">
          <Input
            value={form.description}
            onChange={(e) => {
              set({ description: e.target.value });
              setSample(false);
            }}
          />
        </Field>
        <Field label="Comment" className="sm:col-span-2">
          <Textarea
            value={form.comment}
            onChange={(e) => set({ comment: e.target.value })}
            rows={2}
            className="bg-surface"
          />
        </Field>
      </div>
      {sample && (
        <p className="mt-2 text-sm font-semibold text-warning">
          Sample data: nobody has reviewed the provider, visit, reason and time. Booked as it is,
          the appointment is marked as sample data.
        </p>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-sm font-semibold text-critical">
          {problem}
        </p>
      )}
    </ModalDialog>
  );
}
