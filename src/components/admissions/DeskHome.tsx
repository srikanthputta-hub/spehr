import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { EmptyState } from "@/components/common/EmptyState";
import { SummaryLine } from "@/components/common/SummaryLine";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { useVisibilityRefetch } from "@/hooks/useVisibilityRefetch";
import { supabase } from "@/integrations/supabase/client";
import { appointmentStatusLabel } from "@/lib/appointment-booking";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import {
  admittedToday,
  arrivalsToday,
  bedTally,
  dischargedToday,
  type BedTally,
} from "@/lib/desk-summary";
import { formatCellTime, formatDateTime, formatTime } from "@/lib/format";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName, listNameOf } from "@/lib/patient-name";
import { utcDayRange } from "@/lib/utc-day";
import { AppointmentStatus } from "./AppointmentStatus";
import { APPOINTMENT_COLUMNS, setAppointmentStatus, type Appointment } from "./appointments";

interface Admission {
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  name: string;
  age: number | null;
  gender: string | null;
  status: string | null;
  admission_time: string | null;
  discharge_time: string | null;
  room: string | null;
  chief_complaint: string | null;
  assigned_department: string | null;
  insurance_provider: string | null;
}
interface Desk {
  at: Date;
  beds: BedTally;
  admissions: Admission[];
  discharges: number;
  arrivals: Appointment[];
}

async function loadDesk(facility: string): Promise<Desk> {
  const now = new Date();
  const { start: dayStart, end: dayEnd } = utcDayRange(now);
  const { data, error } = await fetchWithTimeout<{
    data: Omit<Desk, "at"> | null;
    error: { message: string } | null;
  }>(
    async () => {
      const [beds, patients, appts] = await Promise.all([
        supabase.from("bed_management").select("status").eq("facility_name", facility),
        supabase
          .from("patients")
          .select(
            "mrn, name, first_name, last_name, age, gender, status, admission_time, discharge_time, room, chief_complaint, assigned_department, insurance_provider",
          )
          .eq("facility_name", facility)
          .or(`admission_time.gte.${dayStart},discharge_time.gte.${dayStart}`)
          .order("admission_time", { ascending: false }),
        supabase
          .from("fhir_appointments")
          .select(APPOINTMENT_COLUMNS)
          .eq("facility_name", facility)
          .gte("start_time", dayStart)
          .lt("start_time", dayEnd),
      ]);
      const failed = beds.error ?? patients.error ?? appts.error;
      if (failed) return { data: null, error: failed };
      return {
        error: null,
        data: {
          beds: bedTally((beds.data ?? []).map((b) => b.status)),
          admissions: admittedToday((patients.data ?? []) as Admission[], now),
          discharges: dischargedToday((patients.data ?? []) as Admission[], now).length,
          arrivals: arrivalsToday((appts.data ?? []) as Appointment[], now),
        },
      };
    },
    { data: null, error: DATABASE_TIMEOUT },
  );
  if (error || !data) throw new Error(error?.message ?? "no answer");
  return { at: now, ...data };
}

const ADMISSIONS: DataTableColumn<Admission>[] = [
  {
    id: "time",
    header: "Admitted",
    value: (a) => a.admission_time,
    text: (a) => formatDateTime(a.admission_time),
    cell: (a) => formatCellTime(a.admission_time),
    className: "whitespace-nowrap",
  },
  {
    id: "patient",
    header: "Patient",
    value: (a) => listName(a, a.name),
    cell: (a) => (
      <Link
        to="/patient/$mrn"
        params={{ mrn: a.mrn }}
        className="font-semibold text-ink hover:underline"
      >
        {listName(a, a.name)}
      </Link>
    ),
    hideable: false,
    className: "whitespace-nowrap",
  },
  {
    id: "agesex",
    header: "Age, sex",
    value: (a) => bannerAgeSex(a.age, a.gender),
    className: "whitespace-nowrap",
  },
  { id: "mrn", header: "MRN", value: (a) => a.mrn, className: "whitespace-nowrap" },
  {
    id: "bed",
    header: "Bed",
    value: (a) => (a.status === "Discharged" ? "Discharged" : a.room || "No bed"),
    className: "whitespace-nowrap",
  },
  {
    id: "service",
    header: "Service",
    value: (a) => a.assigned_department ?? "Not recorded",
    className: "whitespace-nowrap",
  },
  {
    id: "complaint",
    header: "Chief complaint",
    value: (a) => a.chief_complaint ?? "Not recorded",
    className: "whitespace-nowrap",
  },
  {
    id: "payer",
    header: "Payer",
    value: (a) => a.insurance_provider || "Not recorded",
    className: "whitespace-nowrap",
  },
];

/** The desk today: beds, who is still to come, and who came in. */
export function DeskHome({
  facility,
  onOpen,
}: {
  facility: string;
  onOpen: (tab: "roster" | "scheduling" | "beds") => void;
}) {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const navigate = useNavigate();

  const load = useCallback(async () => {
    try {
      setDesk(await loadDesk(facility));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [facility]);

  useEffect(() => {
    setDesk(null);
    void load();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const soon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), 500);
    };
    const filter = `facility_name=eq.${facility}`;
    const ch = supabase.channel(`desk-home-${facility}`);
    for (const table of ["bed_management", "patients", "fhir_appointments"])
      ch.on("postgres_changes", { event: "*", schema: "public", table, filter }, soon);
    ch.subscribe();
    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(ch);
    };
  }, [facility, load]);
  useVisibilityRefetch(load);

  const arrivals: DataTableColumn<Appointment>[] = [
    {
      id: "time",
      header: "Time",
      value: (a) => a.start_time,
      text: (a) => formatDateTime(a.start_time),
      cell: (a) => formatCellTime(a.start_time),
      className: "whitespace-nowrap",
    },
    {
      id: "patient",
      header: "Patient",
      value: (a) => listNameOf(a.patient_name),
      hideable: false,
      className: "whitespace-nowrap font-semibold text-ink",
    },
    {
      id: "mrn",
      header: "MRN",
      value: (a) => a.patient_mrn ?? "New patient",
      className: "whitespace-nowrap",
    },
    {
      id: "service",
      header: "Visit",
      value: (a) => a.service_type ?? "Not recorded",
      className: "whitespace-nowrap",
    },
    {
      id: "provider",
      header: "Provider",
      value: (a) => a.practitioner_name ?? "Not assigned",
      className: "whitespace-nowrap",
    },
    {
      id: "status",
      header: "Status",
      value: (a) => appointmentStatusLabel(a.status),
      cell: (a) => <AppointmentStatus status={a.status} />,
      className: "whitespace-nowrap",
    },
    {
      id: "action",
      header: "Action",
      cell: (a) =>
        a.status === "booked" || a.status === "arrived" ? (
          <Button
            size="sm"
            variant="link"
            className="h-6 px-0"
            disabled={saving === a.id}
            aria-label={`Check in ${a.patient_name}`}
            onClick={async () => {
              setSaving(a.id);
              if (await setAppointmentStatus(a.id, "checked-in")) await load();
              setSaving(null);
            }}
          >
            Check in
          </Button>
        ) : null,
      className: "whitespace-nowrap",
    },
  ];

  const failed = !!error && !desk;
  const figure = (v: number | undefined) => v ?? (failed ? "not read" : null);
  const heading = (title: string, link: string, tab: Parameters<typeof onOpen>[0]) => (
    <>
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      <Button size="sm" variant="link" className="px-1" onClick={() => onOpen(tab)}>
        {link}
      </Button>
    </>
  );
  const problem = error
    ? `The desk could not be read${desk ? "; these are the last figures" : ""}: ${error}`
    : null;

  return (
    <div data-testid="desk-home">
      <SummaryLine
        label={`Today at ${facility}`}
        figures={[
          {
            label: "Beds free",
            value: figure(desk?.beds.available),
            note: desk && `of ${desk.beds.total}, ${desk.beds.turnover} being cleaned`,
          },
          { label: "Still to arrive", value: figure(desk?.arrivals.length) },
          { label: "Admitted today", value: figure(desk?.admissions.length) },
          { label: "Discharged today", value: figure(desk?.discharges) },
        ]}
      >
        {desk && (
          <span className="text-xs text-ink-3">Since 00:00 UTC. Updated {formatTime(desk.at)}</span>
        )}
      </SummaryLine>
      <DataTable
        id="desk-arrivals"
        label="Expected arrivals"
        toolbar={heading("Expected arrivals", "All appointments", "scheduling")}
        columns={arrivals}
        rows={desk?.arrivals ?? []}
        rowKey={(a) => a.id}
        loading={!desk}
        error={problem}
        onRetry={() => void load()}
        scrollClassName="max-h-80"
        empty={
          <EmptyState className="border-0 py-6" description="No one else is booked for today." />
        }
      />
      <div className="mt-3 border-t border-line">
        <DataTable
          id="desk-admissions"
          label="Admitted today"
          toolbar={heading("Admitted today", "Patient census", "roster")}
          columns={ADMISSIONS}
          rows={desk?.admissions ?? []}
          rowKey={(a) => a.mrn}
          loading={!desk && !failed}
          error={failed ? "The admissions could not be read." : null}
          onRowActivate={(a) => void navigate({ to: "/patient/$mrn", params: { mrn: a.mrn } })}
          empty={<EmptyState className="border-0 py-6" description="No admissions yet today." />}
        />
      </div>
    </div>
  );
}
