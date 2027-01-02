import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { LoadingValue, TableSkeleton } from "@/components/common/LoadingSkeleton";
import { StatusBadge } from "@/components/common/StatusBadge";
import { useVisibilityRefetch } from "@/hooks/useVisibilityRefetch";
import { appointmentStatusLabel } from "@/lib/appointment-booking";
import { formatDate, formatTime } from "@/lib/format";
import {
  admittedToday,
  arrivalsToday,
  bedTally,
  dischargedToday,
  type BedTally,
  type DeskAppointment,
  type DeskPatient,
} from "@/lib/desk-summary";
import { readFailed } from "@/lib/read-error";
import { utcDayRange } from "@/lib/utc-day";

/** Rows a panel lists; when there are more, it says how many and where the rest is. */
const LIST_ROWS = 8;

type Admission = DeskPatient & { room: string | null; complaint: string | null };
type Arrival = DeskAppointment & {
  id: string;
  patient_name: string;
  practitioner_name: string | null;
  service_type: string | null;
};
interface Desk {
  at: Date;
  beds: BedTally;
  admissions: Admission[];
  discharges: number;
  arrivals: Arrival[];
}

async function loadDesk(facility: string): Promise<Desk> {
  const now = new Date();
  const { start: dayStart, end: dayEnd } = utcDayRange(now);
  const [beds, patients, appts] = await Promise.all([
    supabase.from("bed_management").select("status").eq("facility_name", facility),
    supabase
      .from("patients")
      .select(
        "mrn, first_name, last_name, status, admission_time, discharge_time, room, chief_complaint",
      )
      .eq("facility_name", facility)
      .or(`admission_time.gte.${dayStart},discharge_time.gte.${dayStart}`)
      .order("admission_time", { ascending: false }),
    supabase
      .from("fhir_appointments")
      .select("id, patient_name, practitioner_name, service_type, start_time, status")
      .eq("facility_name", facility)
      .gte("start_time", dayStart)
      .lt("start_time", dayEnd),
  ]);
  const failed = beds.error ?? patients.error ?? appts.error;
  if (failed) throw new Error(failed.message);
  const rows: Admission[] = (patients.data ?? []).map((p) => ({
    mrn: p.mrn,
    name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || p.mrn,
    status: p.status,
    admission_time: p.admission_time,
    discharge_time: p.discharge_time,
    room: p.room,
    complaint: p.chief_complaint,
  }));
  return {
    at: now,
    beds: bedTally((beds.data ?? []).map((b) => b.status)),
    admissions: admittedToday(rows, now),
    discharges: dischargedToday(rows, now).length,
    arrivals: arrivalsToday((appts.data ?? []) as Arrival[], now),
  };
}

function Tile({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-2xl font-semibold tabular-nums">{value}</div>
      {note && <div className="text-xs text-muted-foreground">{note}</div>}
    </div>
  );
}

function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex min-h-11 items-center justify-between gap-2 border-b border-border bg-secondary/40 px-4 py-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Last row of a shortened list. */
function More({ total, label, onOpen }: { total: number; label: string; onOpen: () => void }) {
  if (total <= LIST_ROWS) return null;
  return (
    <li className="flex items-center justify-between gap-3 px-4 py-2 text-xs text-muted-foreground">
      <span>
        Showing {LIST_ROWS} of {total}
      </span>
      <button
        type="button"
        onClick={onOpen}
        className="-mr-1 rounded px-1 font-semibold text-teal-800 hover:underline"
      >
        {label}
      </button>
    </li>
  );
}

/** The desk at a glance: beds, who is due, who came in today. */
export function DeskHome({
  facility,
  onOpen,
  onBeds,
}: {
  facility: string;
  onOpen: (tab: "roster" | "scheduling" | "beds" | "admit") => void;
  /** Gets the beds each time the desk has read them. Pass a state setter. */
  onBeds: (beds: BedTally) => void;
}) {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await loadDesk(facility);
      setDesk(next);
      onBeds(next.beds);
      setError(null);
    } catch (e) {
      setError(readFailed("The figures for today", e instanceof Error ? e : String(e)));
    }
  }, [facility, onBeds]);

  useEffect(() => {
    setDesk(null);
    setError(null);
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

  const link = (label: string, tab: Parameters<typeof onOpen>[0]) => (
    <button
      type="button"
      onClick={() => onOpen(tab)}
      className="-mr-1 shrink-0 rounded px-1 text-xs font-semibold text-teal-800 hover:underline"
    >
      {label}
    </button>
  );
  const wait = (
    <div className="p-4">
      <TableSkeleton rows={4} columns={3} />
    </div>
  );
  const unread = (
    <p className="px-4 py-8 text-center text-[max(0.8125rem,11px)] text-muted-foreground">
      Could not be loaded.
    </p>
  );
  const n = (v: number | undefined) =>
    v ??
    (error ? (
      <LoadingValue loading={false} failed>
        {v}
      </LoadingValue>
    ) : (
      "…"
    ));

  return (
    <div className="space-y-4" data-testid="desk-home">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">Today at {facility}</h2>
        <span className="text-xs text-muted-foreground">
          {desk
            ? `${formatDate(desk.at)}, updated ${formatTime(desk.at)}`
            : error
              ? "Not loaded"
              : "Loading…"}
        </span>
      </div>

      {error && (
        <InlineError
          message={desk ? `${error} The figures below may be out of date.` : error}
          onRetry={() => void load()}
        />
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile
          label="Beds available"
          value={n(desk?.beds.available)}
          note={
            !desk
              ? undefined
              : desk.beds.total === 0
                ? "no beds are set up"
                : `of ${desk.beds.total}; ${desk.beds.turnover} being cleaned`
          }
        />
        <Tile label="Still to arrive" value={n(desk?.arrivals.length)} note="appointments today" />
        <Tile label="Admitted today" value={n(desk?.admissions.length)} note="since 00:00 UTC" />
        <Tile label="Discharged today" value={n(desk?.discharges)} note="since 00:00 UTC" />
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onOpen("admit")}
          className="h-9 rounded-md bg-navy px-4 text-sm font-semibold text-white hover:bg-navy/90"
        >
          Admit patient
        </button>
        <button
          type="button"
          onClick={() => onOpen("beds")}
          className="h-9 rounded-md border border-slate-300 bg-white px-4 text-sm font-semibold hover:bg-secondary"
        >
          Open bed board
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Expected arrivals" action={link("All appointments", "scheduling")}>
          {!desk ? (
            error ? (
              unread
            ) : (
              wait
            )
          ) : desk.arrivals.length === 0 ? (
            <EmptyState
              className="flex-1 border-0 py-8"
              description="No one else is booked for today."
            />
          ) : (
            <ul className="divide-y divide-border">
              {desk.arrivals.slice(0, LIST_ROWS).map((a) => (
                <li key={a.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                  <span className="w-[76px] shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
                    {formatTime(a.start_time)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{a.patient_name}</span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {[a.service_type, a.practitioner_name].filter(Boolean).join(" · ") || "—"}
                    </span>
                  </span>
                  <StatusBadge status="neutral" label={appointmentStatusLabel(a.status)} />
                </li>
              ))}
              <More
                total={desk.arrivals.length}
                label="See all appointments"
                onOpen={() => onOpen("scheduling")}
              />
            </ul>
          )}
        </Panel>
        <Panel title="Admitted today" action={link("Patient census", "roster")}>
          {!desk ? (
            error ? (
              unread
            ) : (
              wait
            )
          ) : desk.admissions.length === 0 ? (
            <EmptyState className="flex-1 border-0 py-8" description="No admissions yet today." />
          ) : (
            <ul className="divide-y divide-border">
              {desk.admissions.slice(0, LIST_ROWS).map((a) => (
                <li key={a.mrn}>
                  <Link
                    to="/patient/$mrn"
                    params={{ mrn: a.mrn }}
                    className="flex items-center gap-3 px-4 py-2 text-sm transition-colors hover:bg-secondary/60"
                  >
                    <span className="w-[76px] shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
                      {formatTime(a.admission_time)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{a.name}</span>
                      <span className="line-clamp-2 text-xs text-muted-foreground">
                        {a.complaint ?? "—"}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-xs">{a.room ?? "No bed"}</span>
                  </Link>
                </li>
              ))}
              <More
                total={desk.admissions.length}
                label="See all in the census"
                onOpen={() => onOpen("roster")}
              />
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
