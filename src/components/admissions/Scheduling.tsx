import { useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { PAGE_LIST, WorkQueue } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { appointmentStatusLabel } from "@/lib/appointment-booking";
import { formatCellTime, formatDate, formatDateTime } from "@/lib/format";
import { listNameOf } from "@/lib/patient-name";
import { utcDay } from "@/lib/utc-day";
import { AppointmentStatus } from "./AppointmentStatus";
import { AppointmentPane } from "./AppointmentPane";
import { bookedBy, isRequest, type Appointment } from "./appointments";
import { BookAppointment } from "./BookAppointment";
import { DayGrid } from "./DayGrid";
import { APPOINTMENT_LIMITS, useAppointments, type AppointmentList } from "./useAppointments";

// The calendar works with dates of the computer's zone, the schedule with UTC days ("2026-12-22"). These translate the
// day itself, never a moment.
const calendarDate = (day: string): Date => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const dayOfCalendar = (d: Date): string =>
  utcDay(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
const addDays = (day: string, n: number): string =>
  utcDay(new Date(Date.parse(`${day}T00:00:00.000Z`) + n * 86_400_000));
const weekday = (day: string): string =>
  new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-US", {
    weekday: "long",
    timeZone: "UTC",
  });

/** A list of appointments. `oneDay`: all of the same day, so the time alone is enough. */
function appointmentColumns(oneDay: boolean, now: number): DataTableColumn<Appointment>[] {
  const time = (at: string) =>
    oneDay ? new Date(at).toISOString().slice(11, 16) : formatCellTime(at, now);
  return [
    {
      id: "start",
      header: "Start",
      value: (a) => a.start_time,
      text: (a) => formatDateTime(a.start_time),
      cell: (a) => time(a.start_time),
      hideable: false,
      className: "whitespace-nowrap",
    },
    {
      id: "length",
      header: "Length",
      align: "right",
      value: (a) => (Date.parse(a.end_time) - Date.parse(a.start_time)) / 60_000,
      cell: (a) =>
        `${Math.round((Date.parse(a.end_time) - Date.parse(a.start_time)) / 60_000)} min`,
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
      id: "provider",
      header: "Provider",
      value: (a) => a.practitioner_name ?? "Not assigned",
      className: "whitespace-nowrap",
    },
    {
      id: "service",
      header: "Visit",
      value: (a) => a.service_type ?? "Not recorded",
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
      id: "origin",
      header: "Booked by",
      value: bookedBy,
      cell: (a) =>
        a.origin === "reception-auto-fill" && !a.accepted_by ? (
          <span className="font-semibold text-warning">{bookedBy(a)}</span>
        ) : (
          bookedBy(a)
        ),
      className: "whitespace-nowrap",
    },
    {
      id: "reason",
      header: "Reason",
      value: (a) => a.description ?? "Not recorded",
      className: "whitespace-nowrap",
    },
  ];
}

/** The appointments of a facility: one day by provider or as a list, everything still to come, and what is over. */
export function Scheduling({ facility }: { facility: string }) {
  const [now, setNow] = useState(() => Date.now());
  const today = utcDay(new Date(now));
  const [day, setDay] = useState(today);
  const [tab, setTab] = useState<AppointmentList>("day");
  // A grid needs the width; on a phone the day opens as a list.
  const [view, setView] = useState<"grid" | "list">(() =>
    window.matchMedia("(min-width: 768px)").matches ? "grid" : "list",
  );
  const [picking, setPicking] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [booking, setBooking] = useState<{ start?: string; provider?: string } | null>(null);
  const lists = useAppointments(facility, day);
  const { reload } = lists;

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => setSelectedId(null), [facility, day, tab]);

  const list = lists[tab];
  const selected = list?.rows.find((a) => a.id === selectedId) ?? null;
  const count = (id: AppointmentList) => {
    const l = lists[id];
    return l && !(l.error && l.rows.length === 0) ? l.rows.length : null;
  };
  const full = (list?.rows.length ?? 0) >= APPOINTMENT_LIMITS[tab];
  const requests = lists.upcoming?.rows.filter((a) => isRequest(a.status)).length ?? 0;
  const bookedDays = useMemo(
    () => new Set((lists.upcoming?.rows ?? []).map((a) => utcDay(a.start_time))),
    [lists.upcoming],
  );
  const cancelled = lists.day?.rows.filter((a) => a.status === "cancelled").length ?? 0;
  const dayTitle = `${weekday(day)}, ${formatDate(day)}`;

  return (
    <WorkQueue
      label="Appointments"
      tabs={[
        { id: "day", label: "Day", count: count("day") },
        { id: "upcoming", label: "All upcoming", count: count("upcoming") },
        { id: "history", label: "Completed or cancelled", count: count("history") },
      ]}
      tab={tab}
      onTab={(id) => setTab(id as AppointmentList)}
      note={
        full
          ? `Only ${tab === "history" ? "the latest" : "the first"} ${APPOINTMENT_LIMITS[tab]} are listed; there may be more`
          : requests > 0 &&
            `${requests} ${requests === 1 ? "request waits" : "requests wait"} for confirmation`
      }
      detailLabel={selected ? `Appointment of ${listNameOf(selected.patient_name)}` : "Appointment"}
      detail={
        selected && <AppointmentPane key={selected.id} appointment={selected} onChanged={reload} />
      }
      onCloseDetail={() => setSelectedId(null)}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-line bg-surface px-2 py-1">
        {tab === "day" && (
          <>
            <Button
              size="sm"
              variant="outline"
              className="px-1.5"
              aria-label="Previous day"
              onClick={() => setDay(addDays(day, -1))}
            >
              <ChevronLeft aria-hidden />
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={day === today}
              onClick={() => setDay(today)}
            >
              Today
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="px-1.5"
              aria-label="Next day"
              onClick={() => setDay(addDays(day, 1))}
            >
              <ChevronRight aria-hidden />
            </Button>
            <Popover open={picking} onOpenChange={setPicking}>
              <PopoverTrigger asChild>
                <Button size="sm" variant="ghost" className="gap-1.5 text-sm font-semibold">
                  <CalendarDays aria-hidden /> {dayTitle}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-auto p-0" aria-label="Choose a day">
                <Calendar
                  mode="single"
                  today={calendarDate(today)}
                  selected={calendarDate(day)}
                  defaultMonth={calendarDate(day)}
                  onSelect={(d) => {
                    if (d) setDay(dayOfCalendar(d));
                    setPicking(false);
                  }}
                  modifiers={{ booked: (d) => bookedDays.has(dayOfCalendar(d)) }}
                  modifiersClassNames={{ booked: "font-bold underline underline-offset-4" }}
                />
                <p className="border-t border-line px-3 py-1.5 text-xs text-ink-2">
                  Days with open appointments are bold and underlined.
                </p>
              </PopoverContent>
            </Popover>
            <div role="group" aria-label="Show the day as" className="flex">
              {(["grid", "list"] as const).map((v) => (
                <Button
                  key={v}
                  size="sm"
                  variant={view === v ? "secondary" : "ghost"}
                  aria-pressed={view === v}
                  onClick={() => setView(v)}
                >
                  {v === "grid" ? "By provider" : "List"}
                </Button>
              ))}
            </div>
            {view === "grid" && cancelled > 0 && (
              <span className="px-1 text-xs text-ink-2">
                {cancelled} cancelled, shown in the list only
              </span>
            )}
          </>
        )}
        <Button size="sm" className="ml-auto" onClick={() => setBooking({})}>
          Book appointment
        </Button>
      </div>

      {tab === "day" && view === "grid" ? (
        <>
          {list?.error && (
            <div className="p-3">
              <InlineError message={list.error} onRetry={() => void reload()} />
            </div>
          )}
          {!list ? (
            <p className="px-3 py-8 text-center text-sm text-ink-2">Loading…</p>
          ) : (
            // An empty grid would say that everybody is free.
            !(list.error && list.rows.length === 0) && (
              <DayGrid
                day={day}
                facility={facility}
                appointments={list.rows}
                now={now}
                selectedId={selectedId}
                onOpen={setSelectedId}
                onBook={(start, provider) => setBooking({ start, provider })}
              />
            )
          )}
        </>
      ) : (
        <DataTable
          key={tab}
          id={`appointments-${tab}`}
          label={
            tab === "day"
              ? `Appointments on ${formatDate(day)}`
              : tab === "upcoming"
                ? "Upcoming appointments"
                : "Completed or cancelled appointments"
          }
          columns={appointmentColumns(tab === "day", now)}
          rows={list?.rows ?? []}
          rowKey={(a) => a.id}
          loading={!list}
          error={list?.error}
          onRetry={() => void reload()}
          filter="Find patient, MRN, provider or visit"
          csvName="appointments"
          onRowActivate={(a) => setSelectedId(a.id)}
          selectedKey={selectedId}
          severity={(a) => (isRequest(a.status) ? "warning" : "none")}
          scrollClassName={PAGE_LIST}
          empty={
            <EmptyState
              className="border-0"
              description={
                tab === "day"
                  ? `No appointments on ${dayTitle}.`
                  : tab === "upcoming"
                    ? "No open appointments from today on."
                    : "No appointment has been completed or cancelled."
              }
            />
          }
        />
      )}

      {booking && (
        <BookAppointment
          facility={facility}
          start={booking.start}
          provider={booking.provider}
          onClose={() => setBooking(null)}
          onBooked={(startIso) => {
            setBooking(null);
            setDay(utcDay(startIso));
            void reload();
          }}
        />
      )}
    </WorkQueue>
  );
}
