import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { DetailSection } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  APPT_STATUSES,
  appointmentStatusLabel,
  endFromDuration,
  fromTimeInput,
  toTimeInput,
} from "@/lib/appointment-booking";
import { formatDate, formatDateTime, formatTime } from "@/lib/format";
import { listNameOf } from "@/lib/patient-name";
import { AppointmentStatus } from "./AppointmentStatus";
import {
  bookedBy,
  isRequest,
  moveAppointment,
  setAppointmentStatus,
  type Appointment,
} from "./appointments";
import { Field, Select } from "./fields";

/** What the desk usually does next with a visit in this state. */
const NEXT: Record<string, [status: string, action: string][]> = {
  proposed: [["booked", "Confirm"]],
  pending: [["booked", "Confirm"]],
  waitlist: [["booked", "Confirm"]],
  booked: [
    ["checked-in", "Check in"],
    ["noshow", "No-show"],
  ],
  arrived: [["checked-in", "Check in"]],
  "checked-in": [["fulfilled", "Complete visit"]],
};
const CAN_CANCEL = new Set(["proposed", "pending", "waitlist", "booked", "arrived"]);

/** One appointment beside the schedule: who, when, with whom, why, and what the desk does with it. */
export function AppointmentPane({
  appointment: a,
  onChanged,
}: {
  appointment: Appointment;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const run = async (change: () => Promise<boolean>) => {
    setBusy(true);
    const done = await change();
    if (done) await onChanged();
    setBusy(false);
    return done;
  };
  const setStatus = (status: string) => void run(() => setAppointmentStatus(a.id, status));
  const minutes = Math.round((Date.parse(a.end_time) - Date.parse(a.start_time)) / 60_000);

  return (
    <>
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">{listNameOf(a.patient_name)}</h2>
        <p className="text-sm tabular-nums text-ink">
          {formatDate(a.start_time)}, {formatTime(a.start_time).replace(" UTC", "")} to{" "}
          {formatTime(a.end_time)} ({minutes} min)
        </p>
        <p className="text-sm">
          <AppointmentStatus status={a.status} />
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {(NEXT[a.status] ?? []).map(([status, action], i) => (
            <Button
              key={status}
              size="sm"
              variant={i === 0 ? "default" : "outline"}
              disabled={busy}
              onClick={() => setStatus(status)}
            >
              {action}
            </Button>
          ))}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            aria-expanded={moving}
            onClick={() => setMoving((m) => !m)}
          >
            Reschedule
          </Button>
          {CAN_CANCEL.has(a.status) && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setStatus("cancelled")}
            >
              {isRequest(a.status) ? "Decline" : "Cancel appointment"}
            </Button>
          )}
        </div>
        {moving && (
          <MoveForm
            appointment={a}
            minutes={minutes}
            busy={busy}
            onMove={async (start, end) => {
              if (await run(() => moveAppointment(a.id, start, end))) setMoving(false);
            }}
          />
        )}
      </div>
      <DetailSection title="Patient">
        {a.patient_mrn ? (
          <Link
            to="/patient/$mrn"
            params={{ mrn: a.patient_mrn }}
            className="font-semibold text-teal hover:underline"
          >
            {a.patient_mrn}
          </Link>
        ) : (
          "New patient, no MRN yet"
        )}
      </DetailSection>
      <DetailSection title="Visit">
        <dl className="grid grid-cols-[6rem_1fr] gap-x-2 gap-y-0.5">
          {[
            ["Provider", a.practitioner_name ?? "Not assigned"],
            ["Visit", a.service_type ?? "Not recorded"],
            ["Reason", a.description ?? "Not recorded"],
            ["Comment", a.comment ?? "None"],
            ["Booked by", bookedBy(a)],
          ].map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-ink-2">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </DetailSection>
      <div className="px-3 py-2">
        <Field label="Set another status">
          <Select value={a.status} disabled={busy} onChange={(e) => setStatus(e.target.value)}>
            {!(APPT_STATUSES as string[]).includes(a.status) && (
              <option value={a.status}>{appointmentStatusLabel(a.status)}</option>
            )}
            {APPT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {appointmentStatusLabel(s)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </>
  );
}

function MoveForm({
  appointment: a,
  minutes,
  busy,
  onMove,
}: {
  appointment: Appointment;
  minutes: number;
  busy: boolean;
  onMove: (startIso: string, endIso: string) => Promise<void>;
}) {
  const [start, setStart] = useState(() => toTimeInput(new Date(a.start_time)));
  const [end, setEnd] = useState(() => toTimeInput(new Date(a.end_time)));
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      aria-label="Reschedule"
      className="mt-2 grid gap-2 border-t border-line pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        const [from, to] = [fromTimeInput(start), fromTimeInput(end)];
        if (!from || !to) return setProblem("Enter a start and an end.");
        if (to <= from) return setProblem("The end must be after the start.");
        setProblem(null);
        void onMove(from, to);
      }}
    >
      <Field label="New start, UTC" required>
        <Input
          type="datetime-local"
          value={start}
          onChange={(e) => {
            setStart(e.target.value);
            // The visit keeps its length.
            setEnd(endFromDuration(e.target.value, Math.max(minutes, 15)));
          }}
        />
      </Field>
      <Field label="New end, UTC" required>
        <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
      </Field>
      {problem && (
        <p role="alert" className="text-sm font-semibold text-critical">
          {problem}
        </p>
      )}
      <p className="text-xs text-ink-2">Saving also sets the appointment to booked.</p>
      <Button type="submit" size="sm" disabled={busy} className="justify-self-start">
        Save new time
      </Button>
    </form>
  );
}
