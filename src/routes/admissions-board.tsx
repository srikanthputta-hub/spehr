import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  BedDouble,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  LayoutList,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Wand2,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import { BoardHeader } from "@/components/BoardShell";
import { InlineError } from "@/components/common/InlineError";
import { useCurrentTabInView } from "@/hooks/useCurrentTabInView";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { useFacility, useActiveStaff } from "@/lib/facility-context";
import { physiciansFor } from "@/lib/medical-staff";
import { admitPatient, type AdmitInput, type AdmitResult } from "@/lib/admit-patient";
import { AdmitPatientModal } from "@/components/admissions/AdmitPatientModal";
import { BedManagementBoard } from "@/components/admissions/BedManagementBoard";
import { DeskHome } from "@/components/admissions/DeskHome";
import { ModalDialog } from "@/components/common/ModalDialog";
import { matchesCensus } from "@/lib/census-search";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { InfoHint } from "@/components/ui/info-hint";
import { StatusBadge } from "@/components/common/StatusBadge";
import { EmptyState } from "@/components/common/EmptyState";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Calendar, CalendarDayButton } from "@/components/ui/calendar";
import { titleHead } from "@/lib/page-title";
import { readFailed, readFailureReason } from "@/lib/read-error";
import { BedCheckError } from "@/hooks/useAIAutomation";
import { formatDate, formatDateTime, formatTime } from "@/lib/format";
import { utcDay, utcDayRange } from "@/lib/utc-day";

import {
  APPT_DURATIONS,
  APPT_STATUSES,
  DEFAULT_APPT_MINUTES,
  appointmentStatusLabel,
  endFromDuration,
  nextQuarterHour,
  patientSearchFilters,
  toLocalInput,
} from "@/lib/appointment-booking";

export const Route = createFileRoute("/admissions-board")({
  head: titleHead("Admissions Desk"),
  // ?tab=admit|roster|scheduling|beds, so a tab can be linked to. Anything else is the desk's home.
  validateSearch: (search: Record<string, unknown>): { tab?: DeskTab } => ({
    tab: DESK_TABS.find((t) => t === search.tab),
  }),
  component: AdmissionsBoard,
});

const DESK_TABS = ["admit", "roster", "scheduling", "beds"] as const;
type DeskTab = (typeof DESK_TABS)[number];

const TAB_BAR: { key: DeskTab | undefined; label: string; icon: LucideIcon }[] = [
  { key: undefined, label: "Home", icon: ClipboardList },
  { key: "admit", label: "Admit Patient", icon: UserPlus },
  { key: "roster", label: "Patient Census", icon: Users },
  { key: "scheduling", label: "Scheduling", icon: CalendarClock },
  { key: "beds", label: "Bed Management", icon: BedDouble },
];

function AdmissionsBoard() {
  const { facility } = useFacility();
  const staff = useActiveStaff("Reception");
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  const setTab = (next: DeskTab | undefined) => void navigate({ search: { tab: next } });
  // Null while loading, "failed" when the latest read failed.
  const [bedCounts, setBedCounts] = useState<
    { available: number; total: number } | "failed" | null
  >(null);
  const tabRow = useCurrentTabInView<HTMLElement>(tab);

  useEffect(() => {
    let cancelled = false;
    setBedCounts(null);
    const load = async () => {
      const { data } = await fetchWithTimeout(
        async () => {
          const res = await supabase
            .from("bed_management")
            .select("status")
            .eq("facility_name", facility);
          return { data: res.data, error: res.error };
        },
        { data: null, error: DATABASE_TIMEOUT },
      );
      if (cancelled) return;
      if (!data) return setBedCounts("failed");
      const available = data.filter((b) => (b.status ?? "").toLowerCase() === "available").length;
      setBedCounts({ available, total: data.length });
    };
    load();
    const ch = supabase
      .channel(`reception-bed-count-${facility}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "bed_management",
          filter: `facility_name=eq.${facility}`,
        },
        () => load(),
      )
      .subscribe();
    return () => {
      cancelled = true;
      supabase.removeChannel(ch);
    };
  }, [facility]);

  const handleAdmit = async (input: AdmitInput): Promise<AdmitResult> => {
    // Every refusal is shown in the dialog. A pop-up as well would cover its Admit button.
    // Not while the beds are not counted: admitPatient looks for a free bed itself.
    if (bedCounts && bedCounts !== "failed" && bedCounts.total > 0 && bedCounts.available === 0) {
      const error = `No empty beds: ${facility} is at full capacity (${bedCounts.total}/${bedCounts.total} occupied). Please direct the patient to the Patient Lounge until a bed is released.`;
      return { ok: false, error };
    }
    let res: AdmitResult;
    try {
      res = await admitPatient(facility, input);
    } catch (e) {
      if (e instanceof BedCheckError) return { ok: false, error: e.message };
      throw e;
    }
    if (!res.ok) return res;
    toast.success("Patient admitted", {
      description: `${res.patient?.first_name} ${res.patient?.last_name} · ${res.patient?.mrn}`,
    });
    setTab("roster");
    return res;
  };

  return (
    <main className="min-h-screen bg-background">
      <BoardHeader
        title="Admissions Desk"
        subtitle={`${staff.name} · ${staff.facility} — ${staff.ward}`}
        badge="Reception"
      />

      <div className="on-dark sticky top-[var(--sim-strip-h)] z-10 border-b border-border bg-navy text-white">
        <div className="max-w-[1448px] mx-auto px-4 md:px-6 h-12 flex items-center gap-2">
          <nav
            ref={tabRow}
            aria-label="Admissions desk"
            className="flex-1 min-w-0 overflow-x-auto snap-x snap-mandatory board-tabs-scroll"
          >
            <div className="flex items-center gap-1 w-max">
              {TAB_BAR.map((t) => {
                const Icon = t.icon;
                const active = tab === t.key;
                return (
                  <button
                    key={t.label}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setTab(t.key)}
                    className={`snap-start shrink-0 inline-flex items-center gap-1.5 h-9 px-3 rounded-md text-xs font-semibold transition ${
                      active
                        ? "bg-teal-fill text-white shadow"
                        : "text-white/80 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden /> {t.label}
                  </button>
                );
              })}
            </div>
          </nav>
          <div className="hidden sm:inline-flex shrink-0 text-[11px] text-white/80 items-center gap-1">
            {bedCounts === null
              ? "Counting beds"
              : bedCounts === "failed"
                ? "Beds could not be counted"
                : bedCounts.total === 0
                  ? "No beds set up"
                  : `${bedCounts.available} / ${bedCounts.total} beds open`}
            <InfoHint
              text={`Beds where bed_management.status = "Available" at ${facility}. Beds in "Cleaning" or "Disinfecting" are not counted as open — they roll back to Available automatically when the cleaning cycle finishes.`}
            />
          </div>
        </div>
      </div>

      <div className="max-w-[1448px] mx-auto px-4 py-4 space-y-4 md:px-6 md:py-6">
        {!tab && <DeskHome facility={facility} onOpen={setTab} onBeds={setBedCounts} />}
        {/* Keep roster mounted to preserve state and avoid remount flash on tab switch */}
        <div style={{ display: tab === "roster" ? "block" : "none" }}>
          <RosterTab facility={facility} />
        </div>
        {tab === "scheduling" && (
          <ClientOnly>
            <SchedulingTab facility={facility} />
          </ClientOnly>
        )}
        {(tab === "admit" || tab === "beds") && (
          <div className="rounded-xl border border-dashed border-border bg-card/40 p-10 text-center text-sm text-muted-foreground">
            Opening {tab === "admit" ? "admission form" : "bed board"}…
          </div>
        )}
      </div>

      {tab === "admit" && (
        <AdmitPatientModal onClose={() => setTab("roster")} onSubmit={handleAdmit} />
      )}
      {tab === "beds" && (
        <BedManagementBoard facility={facility} onClose={() => setTab("roster")} />
      )}
    </main>
  );
}

/* ----------------------------------------------------------------- */
/* Patient Roster — admitted (in-progress) + recently discharged      */
/* ----------------------------------------------------------------- */

interface EncounterRow {
  mrn: string;
  name: string;
  dob: string | null;
  address: string | null;
  status: "in-progress" | "finished";
  start: string | null;
  end: string | null;
  room: string | null;
  complaint: string | null;
  diagnosis: string | null;
}

type RosterPatient = Pick<
  Database["public"]["Tables"]["patients"]["Row"],
  | "mrn"
  | "first_name"
  | "last_name"
  | "dob"
  | "address"
  | "status"
  | "admission_time"
  | "discharge_time"
  | "room"
  | "chief_complaint"
  | "diagnosis"
>;

const ROSTER_COLUMNS: DataTableColumn<EncounterRow>[] = [
  {
    id: "mrn",
    header: "MRN",
    value: (r) => r.mrn,
    className: "whitespace-nowrap font-mono",
  },
  {
    id: "name",
    header: "Patient",
    value: (r) => r.name || null,
    className: "min-w-[140px] font-semibold text-ink",
  },
  { id: "room", header: "Room", value: (r) => r.room, className: "whitespace-nowrap font-mono" },
  {
    id: "diagnosis",
    header: "Diagnosis / Complaint",
    value: (r) => r.diagnosis ?? r.complaint,
    className: "max-w-[280px] truncate",
    cell: (r) => <span title={r.complaint ?? undefined}>{r.diagnosis ?? r.complaint ?? "—"}</span>,
  },
  {
    id: "dob",
    header: "Date of Birth",
    value: (r) => r.dob,
    text: (r) => formatDate(r.dob),
    cell: (r) => formatDate(r.dob),
    className: "whitespace-nowrap tabular-nums",
  },
  {
    id: "address",
    header: "Address",
    value: (r) => r.address,
    className: "max-w-[260px] truncate",
    cell: (r) => <span title={r.address ?? undefined}>{r.address ?? "—"}</span>,
  },
  {
    id: "admitted",
    header: "Admitted",
    value: (r) => r.start,
    text: (r) => formatDateTime(r.start),
    cell: (r) => formatDateTime(r.start),
    className: "whitespace-nowrap tabular-nums",
  },
  {
    id: "discharged",
    header: "Discharged",
    value: (r) => r.end,
    text: (r) => formatDateTime(r.end),
    cell: (r) => formatDateTime(r.end),
    className: "whitespace-nowrap tabular-nums",
  },
];

function RosterTab({ facility }: { facility: string }) {
  const [rows, setRows] = useState<EncounterRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const initialLoadRef = useRef(true);

  const load = async () => {
    // Source: `patients` (the local mirror of the FHIR Encounter resource).
    // status = 'Admitted' → FHIR Encounter.status = in-progress
    // status = 'Discharged' → FHIR Encounter.status = finished
    if (initialLoadRef.current) setLoading(true);
    const { data, error } = await fetchWithTimeout<{
      data: RosterPatient[] | null;
      error: { message: string } | null;
    }>(
      async () => {
        const res = await supabase
          .from("patients")
          .select(
            "mrn, first_name, last_name, dob, address, status, admission_time, discharge_time, room, chief_complaint, diagnosis",
          )
          .eq("facility_name", facility)
          .order("admission_time", { ascending: false })
          .limit(150);
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    );
    setLoadError(error ? readFailed("The census", error) : null);
    if (error) {
      setLoading(false);
      return;
    }
    const mapped: EncounterRow[] = (data ?? []).map((p) => ({
      mrn: p.mrn,
      name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
      dob: p.dob ?? null,
      address: p.address ?? null,
      status: (p.status ?? "").toLowerCase() === "discharged" ? "finished" : "in-progress",
      start: p.admission_time ?? null,
      end: p.discharge_time ?? null,
      room: p.room ?? null,
      complaint: p.chief_complaint ?? null,
      diagnosis: p.diagnosis ?? null,
    }));
    setRows(mapped);
    setLoading(false);
    initialLoadRef.current = false;
  };

  useEffect(() => {
    // Another facility is another census: a failed read must not leave the previous one's patients under its name.
    initialLoadRef.current = true;
    setRows([]);
    setLoadError(null);
    load();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLoad = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void load();
      }, 300);
    };
    const ch = supabase
      .channel(`reception-roster-${facility}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "patients", filter: `facility_name=eq.${facility}` },
        scheduleLoad,
      )
      .subscribe();
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(ch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facility]);

  const filtered = useMemo(() => {
    return rows.filter((r) =>
      matchesCensus(
        [r.mrn, r.name, r.room, r.address, formatDate(r.dob), r.dob, r.complaint, r.diagnosis],
        query,
      ),
    );
  }, [rows, query]);

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 min-h-12 border-b border-border bg-secondary/40">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-4 w-4 text-teal" />
          <h2 className="text-sm font-semibold">Patient Census</h2>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative min-w-0 flex-1">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, MRN, room, diagnosis…"
              aria-label="Search the census by name, MRN, room, diagnosis, complaint or address"
              className="h-8 w-full sm:w-72 rounded-md border border-slate-200 bg-white pl-8 pr-3 text-xs outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
            />
          </div>
          <button
            onClick={load}
            className="inline-grid shrink-0 place-items-center h-8 w-8 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
            title="Refresh"
            aria-label="Refresh the census"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {loadError && rows.length === 0 ? (
        <div className="p-3">
          <InlineError message={loadError} onRetry={load} />
        </div>
      ) : (
        <DataTable
          id="census"
          label="Patient census"
          // The first and last column line up with the card's heading.
          className="[&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4 [&_th]:whitespace-nowrap"
          columns={ROSTER_COLUMNS}
          rows={filtered}
          rowKey={(r) => r.mrn + r.status}
          loading={loading}
          error={loadError && `${loadError} The rows below may be out of date.`}
          onRetry={load}
          empty={
            <EmptyState
              className="border-0"
              description={
                rows.length === 0
                  ? "No patients on the census. New admissions appear here automatically."
                  : `No matches for “${query.trim()}”.`
              }
            />
          }
        />
      )}
    </section>
  );
}

// The calendar widget works with local dates, the schedule with UTC days ("2026-12-22", as every count in the app does).
// These translate the day itself, never a moment.
function calendarDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function dayOfCalendar(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* ----------------------------------------------------------------- */
/* Scheduling — FHIR Appointment R4 compatible                        */
/* ----------------------------------------------------------------- */

interface AppointmentRow {
  id: string;
  facility_name: string;
  patient_mrn: string | null;
  patient_name: string;
  practitioner_name: string | null;
  service_type: string | null;
  description: string | null;
  start_time: string;
  end_time: string;
  status: string;
  comment: string | null;
  fhir_id: string | null;
  origin: string | null;
  accepted_by: string | null;
}

type PatientHit = Pick<
  Database["public"]["Tables"]["patients"]["Row"],
  "mrn" | "name" | "first_name" | "last_name" | "dob"
>;

const patientHitName = (p: PatientHit) =>
  `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || p.name || "Unknown";

// Statuses that no longer belong on the "Upcoming" list.
const CLOSED_APPT_STATUSES = ["fulfilled", "cancelled", "noshow"];

function SchedulingTab({ facility }: { facility: string }) {
  const [upcomingRows, setUpcomingRows] = useState<AppointmentRow[]>([]);
  const [historyRows, setHistoryRows] = useState<AppointmentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [upcomingError, setUpcomingError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const initialLoadRef = useRef(true);

  // Upcoming Appointments defaults to today (the UTC day) only, instead of
  // every row the query returns. `null` means "show all upcoming" (the old
  // behavior), restored via the "Show all" button below.
  const today = utcDay(new Date());
  const [selectedDate, setSelectedDate] = useState<string | null>(today);
  const [scheduleView, setScheduleView] = useState<"list" | "calendar">("list");

  const isToday = selectedDate === today;

  // Client-side filter on the already-fetched upcoming rows, same pattern
  // the rest of this component uses (no new fetching paradigm) — the
  // upcoming query itself stays a single "next ~200 open appointments"
  // fetch; this just narrows what's displayed by default.
  const visibleUpcomingRows = useMemo(
    () =>
      selectedDate === null
        ? upcomingRows
        : upcomingRows.filter((r) => utcDay(r.start_time) === selectedDate),
    [upcomingRows, selectedDate],
  );

  // Which days (within the loaded upcoming rows) have at
  // least one open appointment, for the calendar view's "has appointments"
  // dot.
  const appointmentDayKeys = useMemo(() => {
    const set = new Set<string>();
    for (const r of upcomingRows) set.add(utcDay(r.start_time));
    return set;
  }, [upcomingRows]);
  const hasAppointmentsMatcher = (date: Date) => appointmentDayKeys.has(dayOfCalendar(date));

  const load = async () => {
    if (initialLoadRef.current) setLoading(true);
    // Two independent queries instead of one ascending-sorted, limit-100
    // query: with a single query, old fulfilled/cancelled rows (which never
    // stop being "in the past") crowd out real upcoming appointments once a
    // facility accumulates more than ~100 total rows. Upcoming looks back
    // to the start of today, and at least 6h (so a visit that just started/ran
    // slightly over doesn't vanish mid-visit), and excludes closed statuses; History is the closed
    // statuses, most-recent first.
    const sixHoursAgo = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
    const dayStart = utcDayRange(new Date()).start;
    const from = sixHoursAgo < dayStart ? sixHoursAgo : dayStart;
    type FhirAppointmentRow = Database["public"]["Tables"]["fhir_appointments"]["Row"];
    // A read that failed or ran out of time is said, never shown as an empty schedule.
    const failed: { data: FhirAppointmentRow[] | null; error: { message: string } | null } = {
      data: null,
      error: DATABASE_TIMEOUT,
    };
    const [upcomingRes, historyRes] = await Promise.all([
      fetchWithTimeout(async () => {
        const res = await supabase
          .from("fhir_appointments")
          .select("*")
          .eq("facility_name", facility)
          .not("status", "in", `(${CLOSED_APPT_STATUSES.join(",")})`)
          .gte("start_time", from)
          .order("start_time", { ascending: true })
          .limit(200);
        return { data: res.data, error: res.error };
      }, failed),
      fetchWithTimeout(async () => {
        const res = await supabase
          .from("fhir_appointments")
          .select("*")
          .eq("facility_name", facility)
          .in("status", CLOSED_APPT_STATUSES)
          .order("start_time", { ascending: false })
          .limit(50);
        return { data: res.data, error: res.error };
      }, failed),
    ]);
    // Rows already on screen stay when a later read fails.
    if (upcomingRes.error)
      setUpcomingError(readFailed("The upcoming appointments", upcomingRes.error));
    else {
      setUpcomingError(null);
      setUpcomingRows((upcomingRes.data ?? []) as AppointmentRow[]);
    }
    if (historyRes.error) setHistoryError(readFailed("The appointment history", historyRes.error));
    else {
      setHistoryError(null);
      setHistoryRows((historyRes.data ?? []) as AppointmentRow[]);
    }
    setLoading(false);
    initialLoadRef.current = false;
  };

  useEffect(() => {
    // As for the census: no other facility's appointments after a failed read.
    initialLoadRef.current = true;
    setUpcomingRows([]);
    setHistoryRows([]);
    setUpcomingError(null);
    setHistoryError(null);
    load();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLoad = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void load();
      }, 300);
    };
    const ch = supabase
      .channel(`reception-appts-${facility}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "fhir_appointments",
          filter: `facility_name=eq.${facility}`,
        },
        scheduleLoad,
      )
      .subscribe();
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(ch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facility]);

  // FHIR write-back for a local status/time change is no longer done here
  // directly (that was the source of the duplicate-FHIR-resource bug: this
  // PUT'd `Appointment/{local-uuid}` while the outbound poller separately
  // PUT'd `Appointment/appt-{local-uuid}` for the same row). The
  // `needs_fhir_push` DB trigger + `fhir-outbound-poll` now own all
  // outbound Appointment writes, keyed uniformly off `fhir_id`.
  const updateStatus = async (id: string, status: string) => {
    const { error } = await supabase.from("fhir_appointments").update({ status }).eq("id", id);
    if (error) toast.error("Update failed", { description: error.message });
    else toast.success(`Appointment status: ${appointmentStatusLabel(status)}`);
  };

  const reschedule = async (id: string, start: string, end: string) => {
    const startIso = new Date(start).toISOString();
    const endIso = new Date(end).toISOString();
    const { error } = await supabase
      .from("fhir_appointments")
      .update({ start_time: startIso, end_time: endIso, status: "booked" })
      .eq("id", id);
    if (error) {
      toast.error("Reschedule failed", { description: error.message });
      return;
    }
    toast.success("Appointment rescheduled");
  };

  // The lists and "today" are UTC, like the desk's counts. The booking and rescheduling forms use the browser's own
  // date and time fields, so the note names that zone.
  const viewerTz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return null;
    }
  })();

  return (
    <div className="space-y-4">
      <div className="text-xs text-slate-500">
        Days and times in the lists are UTC, like the rest of the app. The booking and rescheduling
        forms take your browser's local time{viewerTz ? ` (${viewerTz})` : ""}.
      </div>
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 min-h-12 border-b border-border bg-secondary/40">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-teal" />
            <h2 className="text-sm font-semibold">Upcoming Appointments</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5">
              <button
                onClick={() => setScheduleView("list")}
                aria-pressed={scheduleView === "list"}
                className={`inline-flex items-center gap-1.5 rounded-[5px] px-2.5 h-[30px] text-xs font-semibold transition ${
                  scheduleView === "list"
                    ? "bg-teal-fill text-white"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <LayoutList className="h-3.5 w-3.5" /> List
              </button>
              <button
                onClick={() => setScheduleView("calendar")}
                aria-pressed={scheduleView === "calendar"}
                className={`inline-flex items-center gap-1.5 rounded-[5px] px-2.5 h-[30px] text-xs font-semibold transition ${
                  scheduleView === "calendar"
                    ? "bg-teal-fill text-white"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <CalendarDays className="h-3.5 w-3.5" /> Calendar
              </button>
            </div>
            <button
              onClick={() => setOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-teal-fill hover:bg-teal-fill/90 text-white px-3 h-9 text-xs font-semibold"
            >
              <Plus className="h-3.5 w-3.5" /> Book Appointment
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 px-4 py-1.5 border-b border-border bg-white">
          <span className="text-xs text-slate-600">
            Showing:{" "}
            <span className="font-semibold text-slate-900">
              {selectedDate === null
                ? "All upcoming"
                : isToday
                  ? "Today"
                  : formatDate(selectedDate)}
            </span>
          </span>
          {!isToday && (
            <button
              onClick={() => setSelectedDate(today)}
              className="rounded-md border border-slate-300 bg-white hover:bg-slate-50 px-2.5 h-8 text-xs font-semibold text-slate-700"
            >
              Today
            </button>
          )}
          {selectedDate !== null && (
            <button
              onClick={() => setSelectedDate(null)}
              className="rounded-md border border-slate-300 bg-white hover:bg-slate-50 px-2.5 h-8 text-xs font-semibold text-slate-700"
            >
              Show all upcoming
            </button>
          )}
        </div>

        {scheduleView === "calendar" && (
          <div className="flex flex-col sm:flex-row sm:items-start gap-4 px-4 py-4 border-b border-border bg-white">
            <Calendar
              mode="single"
              today={calendarDate(today)}
              selected={selectedDate ? calendarDate(selectedDate) : undefined}
              onSelect={(d) => d && setSelectedDate(dayOfCalendar(d))}
              defaultMonth={calendarDate(selectedDate ?? today)}
              modifiers={{ hasAppt: hasAppointmentsMatcher }}
              components={{
                DayButton: (dayButtonProps) => (
                  <div className="relative h-full w-full">
                    <CalendarDayButton {...dayButtonProps} />
                    {dayButtonProps.modifiers.hasAppt && (
                      <span className="pointer-events-none absolute bottom-0.5 left-1/2 -translate-x-1/2 h-1.5 w-1.5 rounded-full bg-teal-fill" />
                    )}
                  </div>
                ),
              }}
              className="rounded-md border border-border"
            />
            <p className="max-w-xs text-xs leading-relaxed text-slate-500 sm:pt-3">
              Dates with a teal dot have open appointments. Click a date to filter the list below to
              just that day.
            </p>
          </div>
        )}

        {/*
          L16: unpaginated — this list silently caps at 200 rows (see the
          query above) with nothing telling the user if there's more.
          Flagging it honestly instead of fixing the cap itself: real
          cursor-based pagination here needs its own careful pass (sort
          stability across the live realtime-triggered reloads above), out
          of scope for this change.
        */}
        {upcomingRows.length >= 200 && (
          <div className="px-4 py-1.5 text-xs text-amber-700 bg-amber-50 border-b border-amber-200">
            Showing the first 200 upcoming appointments — there may be more not shown here.
          </div>
        )}
        <AppointmentTable
          rows={visibleUpcomingRows}
          loading={loading}
          error={upcomingError}
          onRetry={load}
          onUpdateStatus={updateStatus}
          onReschedule={reschedule}
          showActions
          emptyDescription={
            selectedDate === null
              ? "No appointments scheduled in this list."
              : isToday
                ? "No appointments scheduled for today."
                : `No appointments scheduled for ${formatDate(selectedDate)}.`
          }
        />
      </section>

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="flex items-center px-4 h-12 border-b border-border bg-secondary/40">
          <CheckCircle2 className="h-4 w-4 text-slate-500 mr-2" />
          <h2 className="text-sm font-semibold">Completed / Cancelled</h2>
        </div>
        {historyRows.length >= 50 && (
          <div className="px-4 py-1.5 text-xs text-amber-700 bg-amber-50 border-b border-amber-200">
            Showing the 50 most recent — there may be more not shown here.
          </div>
        )}
        <AppointmentTable
          rows={historyRows}
          loading={loading}
          error={historyError}
          onRetry={load}
          onUpdateStatus={updateStatus}
          onReschedule={reschedule}
          emptyDescription="No appointment has been completed or cancelled yet."
        />
      </section>

      {open && (
        <BookAppointmentModal
          facility={facility}
          onClose={() => setOpen(false)}
          onCreated={() => {
            setOpen(false);
            load();
          }}
        />
      )}
    </div>
  );
}

// Small provenance chip: "Auto-accepted" (accepted_by set, e.g. by the
// reception auto-accept feature) takes precedence over the origin-based
// label. Falls back to "Reception" for reception-booked / legacy rows.
function originChip(r: AppointmentRow): { label: string; cls: string } | null {
  if (r.accepted_by) {
    return { label: "Auto-accepted", cls: "border-violet-200 bg-violet-50 text-violet-700" };
  }
  switch (r.origin) {
    case "recall":
      return { label: "Recall", cls: "border-sky-200 bg-sky-50 text-sky-700" };
    case "myspehr":
      return { label: "Portal", cls: "border-indigo-200 bg-indigo-50 text-indigo-700" };
    case "reception-auto-fill":
      // "Auto-fill" populated practitioner/reason/time with randomly
      // chosen demo values that were never reviewed by staff -- flag it so
      // this never reads as a genuine staff-entered booking.
      return { label: "Auto-filled", cls: "border-amber-300 bg-amber-50 text-amber-800" };
    case "reception":
      return { label: "Reception", cls: "border-slate-200 bg-slate-50 text-slate-600" };
    default:
      return null;
  }
}

function AppointmentTable({
  rows,
  loading,
  error,
  onRetry,
  onUpdateStatus,
  onReschedule,
  showActions,
  emptyDescription = "No appointments scheduled in this list.",
}: {
  rows: AppointmentRow[];
  loading: boolean;
  /** Why the list could not be read. Rows already on screen stay, under the message. */
  error: string | null;
  onRetry: () => void;
  onUpdateStatus: (id: string, status: string) => void;
  onReschedule: (id: string, start: string, end: string) => void | Promise<void>;
  showActions?: boolean;
  emptyDescription?: string;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [editStart, setEditStart] = useState("");
  const [editEnd, setEditEnd] = useState("");
  const toLocal = (iso: string) => {
    const d = new Date(iso);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  };
  return (
    <>
      {error && (
        <div className={rows.length > 0 ? "border-b border-slate-200 p-3" : "p-3"}>
          <InlineError
            message={rows.length > 0 ? `${error} The rows below may be out of date.` : error}
            onRetry={onRetry}
          />
        </div>
      )}
      <div
        role="region"
        aria-label="Appointments, scrolls sideways"
        tabIndex={0}
        hidden={!!error && rows.length === 0}
        className="overflow-x-auto"
      >
        <table className="w-full text-[max(0.78125rem,11px)]">
          <thead>
            <tr className="text-left text-[10px] uppercase tracking-[0.14em] text-slate-600 bg-slate-100 border-b border-slate-300 [&>th]:whitespace-nowrap">
              <th className="px-3 py-2 font-bold pl-4">Start</th>
              <th className="px-3 py-2 font-bold">End</th>
              <th className="px-3 py-2 font-bold">Patient</th>
              <th className="px-3 py-2 font-bold">Practitioner</th>
              <th className="px-3 py-2 font-bold">Service / Reason</th>
              <th className="px-3 py-2 font-bold">Status</th>
              {showActions && <th className="px-3 py-2 font-bold text-right pr-4">Action</th>}
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={showActions ? 7 : 6} className="px-4 py-4">
                  <TableSkeleton rows={4} columns={showActions ? 7 : 6} />
                </td>
              </tr>
            )}
            {!loading &&
              rows.map((r, i) => (
                <Fragment key={r.id}>
                  <tr
                    className={`border-b border-slate-200 last:border-b-0 ${
                      r.status === "proposed" || r.status === "pending"
                        ? "bg-amber-50/70"
                        : i % 2 === 1
                          ? "bg-slate-50/60"
                          : "bg-white"
                    }`}
                  >
                    <td className="py-2 pl-4 pr-3 font-mono text-[11.5px] text-slate-700 whitespace-nowrap">
                      {formatDateTime(r.start_time)}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11.5px] text-slate-500 whitespace-nowrap">
                      {/* The date only when the visit ends on another day than it starts. */}
                      {utcDay(r.end_time) === utcDay(r.start_time)
                        ? formatTime(r.end_time)
                        : formatDateTime(r.end_time)}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1.5">
                        <span className="whitespace-nowrap font-semibold text-slate-900">
                          {r.patient_name}
                        </span>
                        {(() => {
                          const chip = originChip(r);
                          return chip ? (
                            <span
                              className={`inline-flex items-center whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${chip.cls}`}
                            >
                              {chip.label}
                            </span>
                          ) : null;
                        })()}
                      </div>
                      {r.patient_mrn && (
                        <div className="font-mono text-[11px] text-slate-500">{r.patient_mrn}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-700">
                      {r.practitioner_name ?? "—"}
                    </td>
                    <td className="min-w-[200px] px-3 py-2 text-slate-700">
                      <div className="font-medium">{r.service_type ?? "—"}</div>
                      {r.description && (
                        <div className="text-[11px] text-slate-500">{r.description}</div>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge
                        className="whitespace-nowrap"
                        status={
                          r.status === "proposed" || r.status === "pending"
                            ? "warning"
                            : r.status === "booked"
                              ? "success"
                              : r.status === "cancelled" || r.status === "noshow"
                                ? "critical"
                                : "neutral"
                        }
                        label={appointmentStatusLabel(r.status)}
                      />
                    </td>
                    {showActions && (
                      <td className="px-3 py-2 text-right pr-4">
                        <div className="inline-flex items-center gap-1.5">
                          {(r.status === "proposed" || r.status === "pending") && (
                            <>
                              <button
                                onClick={() => onUpdateStatus(r.id, "booked")}
                                className="rounded-md bg-teal-fill hover:bg-teal-fill/90 text-white px-2.5 h-8 text-xs font-semibold"
                                title="Confirm patient-requested appointment"
                              >
                                Confirm
                              </button>
                              <button
                                onClick={() => onUpdateStatus(r.id, "cancelled")}
                                className="rounded-md border border-rose-300 text-rose-700 bg-white hover:bg-rose-50 px-2.5 h-8 text-xs font-semibold"
                              >
                                Cancel
                              </button>
                            </>
                          )}
                          <button
                            onClick={() => {
                              setEditing(editing === r.id ? null : r.id);
                              setEditStart(toLocal(r.start_time));
                              setEditEnd(toLocal(r.end_time));
                            }}
                            className="rounded-md border border-slate-300 bg-white hover:bg-slate-50 px-2.5 h-8 text-xs font-semibold text-slate-700"
                            aria-expanded={editing === r.id}
                          >
                            Reschedule
                          </button>
                          <select
                            value={r.status}
                            onChange={(e) => onUpdateStatus(r.id, e.target.value)}
                            aria-label={`Status of the appointment of ${r.patient_name}`}
                            className="h-8 rounded-md border border-slate-300 bg-white text-xs px-2"
                          >
                            {APPT_STATUSES.map((s) => (
                              <option key={s} value={s}>
                                {appointmentStatusLabel(s)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </td>
                    )}
                  </tr>
                  {editing === r.id && (
                    <tr className="bg-slate-50 border-b border-slate-200">
                      <td colSpan={showActions ? 7 : 6} className="px-4 py-3">
                        <div className="flex flex-wrap items-end gap-3">
                          <label className="flex flex-col gap-1.5 text-[10px] uppercase tracking-wider text-slate-600 font-semibold">
                            New start
                            <input
                              type="datetime-local"
                              value={editStart}
                              onChange={(e) => {
                                setEditStart(e.target.value);
                                setEditEnd(endFromDuration(e.target.value, DEFAULT_APPT_MINUTES));
                              }}
                              className="h-9 rounded-md border border-slate-300 bg-white px-2 text-xs font-normal tracking-normal"
                            />
                          </label>
                          <label className="flex flex-col gap-1.5 text-[10px] uppercase tracking-wider text-slate-600 font-semibold">
                            New end
                            <input
                              type="datetime-local"
                              value={editEnd}
                              onChange={(e) => setEditEnd(e.target.value)}
                              className="h-9 rounded-md border border-slate-300 bg-white px-2 text-xs font-normal tracking-normal"
                            />
                          </label>
                          <button
                            onClick={async () => {
                              if (!editStart || !editEnd) return;
                              if (new Date(editEnd) <= new Date(editStart)) {
                                toast.error("The end must be after the start");
                                return;
                              }
                              await onReschedule(r.id, editStart, editEnd);
                              setEditing(null);
                            }}
                            className="rounded-md bg-teal-fill hover:bg-teal-fill/90 text-white px-3 h-9 text-xs font-semibold"
                          >
                            Save & Confirm
                          </button>
                          <button
                            onClick={() => setEditing(null)}
                            className="rounded-md border border-slate-300 bg-white hover:bg-slate-50 px-3 h-9 text-xs font-semibold text-slate-700"
                          >
                            Close
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
          </tbody>
        </table>
      </div>
      {/* Outside the scrolling table, so the sentence is not cut off on a phone. */}
      {!loading && !error && rows.length === 0 && (
        <EmptyState className="border-0 py-8" description={emptyDescription} />
      )}
    </>
  );
}

function BookAppointmentModal({
  facility,
  onClose,
  onCreated,
}: {
  facility: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [form, setForm] = useState({
    patient_name: "",
    patient_mrn: "",
    patient_dob: "",
    practitioner_name: "",
    service_type: "Outpatient Visit",
    description: "",
    start_time: toLocalInput(nextQuarterHour(new Date())),
    status: "booked",
    comment: "",
  });
  const [minutes, setMinutes] = useState(DEFAULT_APPT_MINUTES);
  const endTime = endFromDuration(form.start_time, minutes);
  const [patientQuery, setPatientQuery] = useState("");
  const [patientHits, setPatientHits] = useState<PatientHit[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [looking, setLooking] = useState(false);
  // True once "Auto-fill" has populated practitioner/service/reason with
  // randomly chosen demo values the user hasn't reviewed. Persisted on the
  // appointment's `origin` so it's never indistinguishable from a genuine
  // staff-entered booking (see originChip above). Cleared the moment the
  // user edits any of those auto-filled fields themselves.
  const [autoFilled, setAutoFilled] = useState(false);

  // The facility's own physicians plus consultants who serve the whole network.
  const PHYSICIANS = physiciansFor(facility);
  const PRACTITIONERS = PHYSICIANS.map((s) => s.name);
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

  const autoFillFromExistingPatient = async () => {
    setLooking(true);
    const { data, error } = await supabase
      .from("patients")
      .select("mrn, first_name, last_name, dob")
      .eq("facility_name", facility)
      .not("mrn", "is", null)
      .order("admission_time", { ascending: false, nullsFirst: false })
      .limit(50);
    setLooking(false);
    if (error) {
      toast.error("Auto-fill failed", { description: readFailureReason(error) });
      return;
    }
    const candidates = (data ?? []).filter((p) => p.mrn);
    if (candidates.length === 0) {
      toast.error(`No existing patients found at ${facility}`);
      return;
    }
    const p = candidates[Math.floor(Math.random() * candidates.length)];
    const start = new Date(Date.now() + (1 + Math.floor(Math.random() * 14)) * 24 * 60 * 60 * 1000);
    start.setHours(
      9 + Math.floor(Math.random() * 8),
      [0, 15, 30, 45][Math.floor(Math.random() * 4)],
      0,
      0,
    );
    setForm({
      patient_name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
      patient_mrn: p.mrn,
      patient_dob: (p.dob as string) ?? "",
      practitioner_name: PRACTITIONERS[Math.floor(Math.random() * PRACTITIONERS.length)],
      service_type: SERVICE_TYPES[Math.floor(Math.random() * SERVICE_TYPES.length)],
      description: REASONS[Math.floor(Math.random() * REASONS.length)],
      start_time: toLocalInput(start),
      status: "booked",
      comment: "",
    });
    setMinutes(DEFAULT_APPT_MINUTES);
    setPatientQuery("");
    setAutoFilled(true);
    toast.success(`Auto-filled with ${p.first_name ?? ""} ${p.last_name ?? ""} (${p.mrn})`);
  };

  // Name / MRN search over this facility's patients, while the dialog's search box has text.
  useEffect(() => {
    const filters = patientSearchFilters(patientQuery);
    if (!filters) {
      setPatientHits(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      let q = supabase
        .from("patients")
        .select("mrn, name, first_name, last_name, dob")
        .eq("facility_name", facility)
        .not("mrn", "is", null);
      for (const f of filters) q = q.or(f);
      const { data, error } = await q
        .order("admission_time", { ascending: false, nullsFirst: false })
        .limit(8);
      if (cancelled) return;
      if (error) toast.error("Patient search failed", { description: readFailureReason(error) });
      setPatientHits(error ? null : (data ?? []));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [patientQuery, facility]);

  const choosePatient = (p: PatientHit) => {
    setForm((f) => ({
      ...f,
      patient_mrn: p.mrn ?? "",
      patient_name: patientHitName(p),
      patient_dob: p.dob ?? "",
    }));
    setPatientQuery("");
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.patient_name.trim()) {
      toast.error("Patient name is required");
      return;
    }
    if (!endTime) {
      toast.error("A start time is required");
      return;
    }
    setSubmitting(true);
    const startIso = new Date(form.start_time).toISOString();
    const endIso = new Date(endTime).toISOString();
    const mrnTrim = form.patient_mrn.trim();
    // Insert only. The `fhir_appointments_mark_dirty` trigger assigns a
    // stable `fhir_id` (`appt-<uuid>`) and flags `needs_fhir_push` — the
    // outbound poller owns the actual FHIR PUT from here, keyed off that
    // same `fhir_id`, so there is exactly one writer and one resource id
    // per appointment (previously this booking flow PUT directly AND the
    // poller separately PUT under a different id for the same row).
    const { data: inserted, error } = await supabase
      .from("fhir_appointments")
      .insert({
        facility_name: facility,
        patient_name: form.patient_name.trim(),
        patient_mrn: mrnTrim || null,
        practitioner_name: form.practitioner_name.trim() || null,
        service_type: form.service_type.trim() || null,
        description: form.description.trim() || null,
        start_time: startIso,
        end_time: endIso,
        status: form.status,
        comment: form.comment.trim() || null,
        origin: autoFilled ? "reception-auto-fill" : "reception",
      })
      .select()
      .maybeSingle();
    if (error) {
      setSubmitting(false);
      toast.error("Could not book appointment", { description: error.message });
      return;
    }

    const fhirId = inserted?.fhir_id ?? `appt-${inserted?.id}`;
    const appt = {
      resourceType: "Appointment",
      id: fhirId,
      status: form.status,
      serviceType: form.service_type.trim() ? [{ text: form.service_type.trim() }] : undefined,
      description: form.description.trim() || undefined,
      start: startIso,
      end: endIso,
      comment: form.comment.trim() || undefined,
      participant: [
        {
          actor: {
            reference: mrnTrim ? `Patient/${mrnTrim}` : undefined,
            identifier: mrnTrim ? { system: "http://spehr.local/mrn", value: mrnTrim } : undefined,
            display: form.patient_name.trim(),
          },
          required: "required",
          status: "accepted",
        },
        ...(form.practitioner_name.trim()
          ? [
              {
                actor: { display: form.practitioner_name.trim() },
                required: "required",
                status: "accepted",
              },
            ]
          : []),
      ],
    };

    // Persist a local FHIR resource mirror (keyed off the SAME fhir_id the
    // outbound poller will PUT under) so the patient portal can query
    // Appointment?actor=Patient/[MRN] without round-tripping to the
    // external server while the poll cycle is in flight.
    try {
      await supabase.rpc("persist_fhir_resource", {
        _resource_type: "Appointment",
        _resource_id: fhirId,
        _mrn: mrnTrim || "",
        _payload: appt,
        _source: "reception-booking",
        _origin: "human",
      });
    } catch {
      /* non-fatal */
    }

    setSubmitting(false);
    toast.success(`Appointment booked for ${form.patient_name.trim()}`);
    onCreated();
  };

  return (
    <ModalDialog
      title="Book Appointment"
      icon={<CalendarClock className="h-4 w-4 text-teal" />}
      description={`${facility}. Times are in your browser's time zone.`}
      size="xl"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border bg-background px-3 h-9 text-xs font-medium hover:bg-secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void autoFillFromExistingPatient()}
            disabled={looking}
            className="inline-flex items-center gap-1.5 rounded-md border border-teal/40 bg-[var(--teal-soft)] text-teal hover:bg-[var(--teal)]/10 px-3 h-9 text-xs font-semibold disabled:opacity-60"
            title="Pick a random existing patient at this facility and fill realistic details"
          >
            {looking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wand2 className="h-3.5 w-3.5" />
            )}
            Auto-fill
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-md bg-teal-fill hover:bg-teal-fill/90 text-white px-4 h-9 text-xs font-semibold shadow-sm disabled:opacity-60"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            Book Appointment
          </button>
        </>
      }
    >
      <div className="grid grid-cols-12 gap-3 text-sm">
        <div className="col-span-12">
          <FormField label="Find patient by name or MRN">
            <input
              type="search"
              value={patientQuery}
              onChange={(e) => setPatientQuery(e.target.value)}
              className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
              placeholder="Two letters or more"
            />
          </FormField>
          {patientHits && (
            <ul
              aria-label="Matching patients"
              className="mt-1 max-h-44 overflow-y-auto rounded-md border border-border bg-card divide-y divide-border"
            >
              {patientHits.length === 0 && (
                <li className="px-3 py-2 text-xs text-muted-foreground">
                  No patient at {facility} matches. Enter the name below to book a new patient.
                </li>
              )}
              {patientHits.map((p) => (
                <li key={p.mrn}>
                  <button
                    type="button"
                    onClick={() => choosePatient(p)}
                    className="w-full px-3 py-2 text-left hover:bg-secondary"
                  >
                    <span className="font-medium">{patientHitName(p)}</span>{" "}
                    <span className="font-mono text-xs text-muted-foreground">{p.mrn}</span>
                    {p.dob && (
                      <span className="text-xs text-muted-foreground">
                        {" "}
                        · born {formatDate(p.dob)}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <FormField label="Patient Name" required className="col-span-12 sm:col-span-7">
          <input
            value={form.patient_name}
            onChange={(e) => setForm({ ...form, patient_name: e.target.value })}
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
            placeholder="John Doe"
          />
        </FormField>
        <FormField label="Patient MRN" className="col-span-12 sm:col-span-5">
          <input
            value={form.patient_mrn}
            onChange={(e) => setForm({ ...form, patient_mrn: e.target.value })}
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
            placeholder="Filled by the search"
          />
        </FormField>
        <FormField label="Date of Birth" className="col-span-12 sm:col-span-5">
          <input
            type="date"
            value={form.patient_dob}
            onChange={(e) => setForm({ ...form, patient_dob: e.target.value })}
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
          />
        </FormField>
        <FormField label="Practitioner / CareTeam" className="col-span-12 sm:col-span-7">
          <select
            value={form.practitioner_name}
            onChange={(e) => {
              setForm({ ...form, practitioner_name: e.target.value });
              setAutoFilled(false);
            }}
            className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
          >
            <option value="">Not assigned</option>
            {PHYSICIANS.map((p) => (
              <option key={`${p.facility}|${p.name}`} value={p.name}>
                {p.name} · {p.specialty}
                {p.facility === facility ? "" : ` (${p.facility})`}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Service Type" className="col-span-12">
          <input
            value={form.service_type}
            onChange={(e) => {
              setForm({ ...form, service_type: e.target.value });
              setAutoFilled(false);
            }}
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
            placeholder="Outpatient Visit"
          />
        </FormField>
        <FormField label="Start" className="col-span-12 sm:col-span-6">
          <input
            type="datetime-local"
            value={form.start_time}
            onChange={(e) => setForm({ ...form, start_time: e.target.value })}
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
          />
        </FormField>
        <FormField label="Duration" className="col-span-12 sm:col-span-6">
          <select
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
            className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
          >
            {APPT_DURATIONS.map((m) => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
          </select>
          <span className="text-[11px] text-muted-foreground" data-testid="appt-end">
            Ends {endTime ? formatDateTime(endTime, { zone: "local" }) : "—"}
          </span>
        </FormField>
        <FormField label="Status" className="col-span-12">
          <select
            value={form.status}
            onChange={(e) => setForm({ ...form, status: e.target.value })}
            className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
          >
            {APPT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {appointmentStatusLabel(s)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Description / Reason" className="col-span-12">
          <input
            value={form.description}
            onChange={(e) => {
              setForm({ ...form, description: e.target.value });
              setAutoFilled(false);
            }}
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
            placeholder="Annual physical, follow-up, etc."
          />
        </FormField>
        <FormField label="Comment" className="col-span-12">
          <textarea
            value={form.comment}
            onChange={(e) => setForm({ ...form, comment: e.target.value })}
            rows={2}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40"
          />
        </FormField>
      </div>
      {autoFilled && (
        <div className="mt-3 rounded-md border px-3 text-xs font-medium leading-relaxed text-amber-800 bg-amber-50 border-amber-200 py-2">
          ⚠ Practitioner, service type, reason and time were auto-filled and have not been reviewed
          — this will be booked and shown as "Auto-filled", not a staff-reviewed appointment, unless
          you edit them first.
        </div>
      )}
    </ModalDialog>
  );
}

function FormField({
  label,
  required,
  className,
  children,
}: {
  label: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={`flex flex-col gap-1.5 ${className ?? ""}`}>
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
        {label}
        {required && (
          <span className="ml-1 text-red-600">
            <span aria-hidden="true">*</span>
            <span className="sr-only"> (required)</span>
          </span>
        )}
      </span>
      {children}
    </label>
  );
}

/* ----------------------------------------------------------------- */
/* Bed Management — shared with the Nurse Dashboard                   */
/* ----------------------------------------------------------------- */
