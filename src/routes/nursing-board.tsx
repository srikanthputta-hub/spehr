import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { BoardHeader } from "@/components/BoardShell";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { CensusFilterBar } from "@/components/shell/CensusFilterBar";
import {
  NO_FILTER,
  departmentOptions,
  isFiltered,
  matchesCensusFilter,
  type CensusFilter,
} from "@/components/shell/census-filters";
import { BedManagementBoard } from "@/components/admissions/BedManagementBoard";
import {
  Loader2,
  Search,
  Users,
  AlertTriangle,
  BedDouble,
  ChevronRight,
  Activity,
  X,
  LogOut,
} from "lucide-react";
import { toast } from "sonner";
import { codeStatus } from "@/lib/code-status";
import { useFacility, useActiveNurse } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { fetchWithTimeout } from "@/lib/async-timeout";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { dischargePatientViaWorker } from "@/lib/discharge-patient";
import { reconcileOrphanedBeds } from "@/lib/admit-patient";
import { InfoHint } from "@/components/ui/info-hint";
import { StatusBadge } from "@/components/common/StatusBadge";
import { LoadingValue, TableSkeleton } from "@/components/common/LoadingSkeleton";
import { EmptyState } from "@/components/common/EmptyState";
import { severityRowVariants } from "@/components/common/SeverityRow";
import { cn } from "@/lib/utils";
import { worstSeverity } from "@/lib/clinical-alert";
import { useBoardAlerts, type BoardPatient } from "@/hooks/useBoardAlerts";
import { ClinicalAlerts } from "@/components/patient/ClinicalAlerts";
import { InlineError } from "@/components/common/InlineError";
import {
  VITAL_INFO,
  lastVitals,
  type VitalKey,
  type VitalsPatient,
  type VitalsReading,
} from "@/lib/vitals";
import { useVitalsClock } from "@/hooks/useVitals";
import { VitalSign } from "@/components/patient/VitalSign";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { nursingTaskCell } from "../../supabase/functions/_shared/operations-uses";
import { titleHead } from "@/lib/page-title";
import { matchesCensus } from "@/lib/census-search";
import { ConfirmDischargeDialog } from "@/components/worklists/ConfirmDischargeDialog";
import { CriticalResultsBadge } from "@/components/worklists/CriticalResultsBadge";
import { formatDateTime, formatTime } from "@/lib/format";

export const Route = createFileRoute("/nursing-board")({
  head: titleHead("Status Board"),
  component: Dashboard,
});

interface PatientRow {
  mrn: string;
  name: string;
  room: string | null;
  age: number;
  sex: string;
  /** As written on the patient record; codeStatus() reads it. */
  code: string | null;
  /** The presenting complaint shown on the board. */
  diagnosis: string;
  /** What the shared vitals model reads from; null until the patient record has loaded. */
  vitals: VitalsPatient | null;
  /** The diagnosis given to it, when there is one. */
  codedDiagnosis?: string | null;
  task: string;
  medsDue: number;
  facility: string;
  unreadLabs: boolean;
  admittedAt: string | null;
  department?: string | null;
}

// `reconcileOrphanedBeds` (releases beds whose `current_patient_mrn` no
// longer maps to an actively admitted patient) is shared from
// @/lib/admit-patient — it used to be duplicated here verbatim.

const BOARD_VITALS: VitalKey[] = ["hr", "bp", "spo2", "rr", "temp"];

const boardPatient = (p: PatientRow): BoardPatient => ({
  mrn: p.mrn,
  chief_complaint: p.diagnosis,
  diagnosis: p.codedDiagnosis ?? null,
  vitals: p.vitals,
});

/** A limit on resuscitation must be seen without opening the chart, and so must a value nobody can be sure about. */
function CodeStatusLine({ value }: { value: string | null }) {
  const { state, text } = codeStatus(value);
  if (state === "limited" || state === "unknown")
    return (
      <div className="mt-0.5">
        <StatusBadge
          status={state === "limited" ? "critical" : "warning"}
          label={state === "limited" ? text : `Code status unclear: ${text}`}
        />
      </div>
    );
  return (
    <div className="text-[11px] font-normal text-slate-500">
      {state === "missing" ? "Code status not recorded" : text}
    </div>
  );
}

/** The last vital signs of a row, each with its unit and H / L flag; "—" until the patient record has loaded. */
function LastVitals({ reading }: { reading: VitalsReading | null }) {
  return (
    <div className="font-mono text-[11.5px] leading-tight tabular-nums whitespace-nowrap">
      {BOARD_VITALS.map((k) => (
        <div key={k}>
          <span className="text-slate-500">{VITAL_INFO[k].label} </span>
          <VitalSign reading={reading} vital={k} />
        </div>
      ))}
      {reading && <div className="text-slate-500">at {formatTime(reading.at)}</div>}
    </div>
  );
}

type ToRowPatient = Pick<
  Database["public"]["Tables"]["patients"]["Row"],
  | "mrn"
  | "first_name"
  | "last_name"
  | "room"
  | "age"
  | "gender"
  | "code_status"
  | "chief_complaint"
  | "diagnosis"
  | "hr"
  | "bp_systolic"
  | "bp_diastolic"
  | "spo2"
  | "meds_due_count"
  | "facility_name"
  | "unread_labs_alert"
  | "admission_time"
  | "rr"
  | "temp"
  | "assigned_department"
>;

function toRow(p: ToRowPatient): PatientRow {
  return {
    mrn: p.mrn,
    name: `${p.first_name} ${p.last_name}`,
    room: p.room,
    age: p.age,
    sex: p.gender,
    code: p.code_status,
    diagnosis: presentingComplaint(p.chief_complaint),
    vitals: p,
    codedDiagnosis: p.diagnosis ?? null,
    task: "—",
    medsDue: p.meds_due_count ?? 1,
    facility: p.facility_name ?? "Memorial Hospital",
    unreadLabs: !!p.unread_labs_alert,
    admittedAt: p.admission_time ?? null,
    department: p.assigned_department,
  };
}

function Dashboard() {
  const navigate = useNavigate();
  const { facility } = useFacility();
  const nurse = useActiveNurse();
  const [email, setEmail] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const [censusFilter, setCensusFilter] = useState<CensusFilter>(NO_FILTER);
  const [patients, setPatients] = useState<PatientRow[]>([]);
  const [loading, setLoading] = useState(true);
  const initialLoadRef = useRef(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [liveConnected, setLiveConnected] = useState(false);
  const [discharging, setDischarging] = useState<PatientRow | null>(null);
  const [showOnlyMedsDue, setShowOnlyMedsDue] = useState(false);
  const [bedBoardOpen, setBedBoardOpen] = useState(false);
  const [bedCounts, setBedCounts] = useState<{ available: number; total: number } | null>(null);
  const [admittedFacilityCount, setAdmittedFacilityCount] = useState<number>(0);
  // Codes per admitted patient (patients.snomed_codes); conditions are read by useBoardAlerts.
  const [codeRows, setCodeRows] = useState<Array<{ mrn: string; snomed_codes: string[] | null }>>(
    [],
  );
  const vitalsNow = useVitalsClock();
  const { gate } = useRolePermissions("RN");

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setEmail(data.session?.user.email ?? "demo@sgroup.health");
      setReady(true);
    });
  }, []);

  useEffect(() => {
    if (!facility) return;
    let cancelled = false;
    const load = async () => {
      await reconcileOrphanedBeds(facility).catch(() => {});
      const { data } = await supabase
        .from("bed_management")
        .select("status")
        .eq("facility_name", facility);
      if (cancelled || !data) return;
      const available = data.filter(
        (b: { status: string | null }) => (b.status ?? "").toLowerCase() === "available",
      ).length;
      setBedCounts({ available, total: data.length });
      const { count } = await supabase
        .from("patients")
        .select("mrn", { count: "exact", head: true })
        .eq("facility_name", facility)
        .eq("status", "Admitted");
      if (!cancelled) setAdmittedFacilityCount(count ?? 0);
    };
    load();
    const ch = supabase
      .channel(`bed-count-${facility}`)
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
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "patients", filter: `facility_name=eq.${facility}` },
        () => load(),
      )
      .subscribe();
    const interval = setInterval(load, 30000);
    return () => {
      cancelled = true;
      supabase.removeChannel(ch);
      clearInterval(interval);
    };
  }, [facility]);

  const alerts = useBoardAlerts(facility, codeRows, vitalsNow);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    // Another facility is a new board: show the loading state, not the previous facility's rows or zero alerts.
    initialLoadRef.current = true;
    setLoading(true);
    setPatients([]);
    const load = async () => {
      if (initialLoadRef.current) setLoading(true);
      setFetchError(null);
      // Floor census is bed-driven. The authoritative list of patients
      // currently on the unit is "every Occupied bed in this facility".
      // We then hydrate patient rows by MRN so the Floor Overview count
      // ALWAYS matches the occupied-bed KPI / Bed Allocation matrix.
      const { data: occBeds, error: bedErr } = await fetchWithTimeout(
        async () => {
          const res = await supabase
            .from("bed_management")
            .select("current_patient_mrn, room_number, bed_letter, status")
            .eq("facility_name", facility)
            .ilike("status", "Occupied%")
            .not("current_patient_mrn", "is", null);
          return { data: res.data, error: res.error };
        },
        { data: [], error: null },
      );
      if (cancelled) return;
      if (bedErr) {
        setFetchError(bedErr.message);
        setLoading(false);
        initialLoadRef.current = false;
        return;
      }
      const bedByMrn = new Map<string, { room: string }>();
      for (const b of occBeds ?? []) {
        if (!b.current_patient_mrn) continue;
        bedByMrn.set(b.current_patient_mrn, {
          room: `${b.room_number}-${b.bed_letter}`,
        });
      }
      const mrns = Array.from(bedByMrn.keys());
      if (mrns.length === 0) {
        setPatients([]);
        setLoading(false);
        initialLoadRef.current = false;
        return;
      }
      const { data, error } = await fetchWithTimeout(
        async () => {
          const res = await supabase
            .from("patients")
            .select(
              "mrn, first_name, last_name, age, gender, code_status, chief_complaint, diagnosis, room, hr, bp_systolic, bp_diastolic, spo2, rr, temp, meds_due_count, facility_name, unread_labs_alert, status, admission_time, snomed_codes, assigned_department",
            )
            .in("mrn", mrns);
          return { data: res.data, error: res.error };
        },
        { data: [], error: null },
      );
      if (cancelled) return;
      if (error) {
        setFetchError(error.message);
        setLoading(false);
        initialLoadRef.current = false;
        return;
      }
      const patientByMrn = new Map<string, NonNullable<typeof data>[number]>();
      for (const p of data ?? []) patientByMrn.set(p.mrn, p);
      setCodeRows((data ?? []).map((p) => ({ mrn: p.mrn, snomed_codes: p.snomed_codes ?? null })));
      // Build one row per occupied bed. If clinical/intake data hasn't
      // initialized yet, surface a minimal "Initializing…" placeholder
      // so the row count still matches the bed tally exactly.
      const rows: PatientRow[] = mrns.map((mrn) => {
        const p = patientByMrn.get(mrn);
        const bed = bedByMrn.get(mrn)!;
        if (p) {
          const row = toRow(p);
          // Prefer the live bed assignment over any stale patient.room.
          return { ...row, room: bed.room, facility };
        }
        return {
          mrn,
          name: "Initializing…",
          room: bed.room,
          age: 0,
          sex: "",
          code: null,
          diagnosis: "Awaiting intake",
          vitals: null,
          task: "—",
          medsDue: 0,
          facility,
          unreadLabs: false,
          admittedAt: null,
        };
      });
      // Sort: real patients first (newest admission), placeholders last by room.
      rows.sort((a, b) => {
        if (!!a.admittedAt !== !!b.admittedAt) return a.admittedAt ? -1 : 1;
        if (a.admittedAt && b.admittedAt) return b.admittedAt.localeCompare(a.admittedAt);
        return (a.room ?? "").localeCompare(b.room ?? "");
      });
      setPatients(rows);
      setLoading(false);
      initialLoadRef.current = false;
    };
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLoad = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void load();
      }, 250);
    };
    load();
    // Re-load whenever bed_management OR patients change for this facility
    // so the Floor Overview tally never drifts from the bed KPI.
    const ch = supabase
      .channel(`floor-census-${facility}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "bed_management",
          filter: `facility_name=eq.${facility}`,
        },
        scheduleLoad,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "patients", filter: `facility_name=eq.${facility}` },
        scheduleLoad,
      )
      .subscribe();
    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(ch);
    };
  }, [ready, facility]);

  useEffect(() => {
    if (!ready) return;
    const channel = supabase
      .channel("patients-live")
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "patients" },
        (payload) => {
          const p = payload.new as Database["public"]["Tables"]["patients"]["Row"];
          setPatients((prev) =>
            prev.map((row) =>
              row.mrn === p.mrn
                ? {
                    ...row,
                    name: `${p.first_name} ${p.last_name}`,
                    // The room stays the assigned bed: patients.room can be out of date.
                    age: p.age,
                    sex: p.gender,
                    code: p.code_status,
                    diagnosis: presentingComplaint(p.chief_complaint),
                    vitals: p,
                    codedDiagnosis: p.diagnosis ?? row.codedDiagnosis,
                    medsDue: p.meds_due_count ?? row.medsDue,
                    unreadLabs: !!p.unread_labs_alert,
                    department: p.assigned_department,
                  }
                : row,
            ),
          );
        },
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "patients" },
        (payload) => {
          // No bed until the census is read again: patients.room can be out of date.
          const row = {
            ...toRow(payload.new as Database["public"]["Tables"]["patients"]["Row"]),
            room: null,
          };
          setPatients((prev) => (prev.some((p) => p.mrn === row.mrn) ? prev : [...prev, row]));
        },
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "patients" },
        (payload) => {
          const oldMrn = (payload.old as { mrn?: string } | null)?.mrn;
          if (!oldMrn) return;
          setPatients((prev) => prev.filter((p) => p.mrn !== oldMrn));
        },
      )
      .subscribe((status) => {
        setLiveConnected(status === "SUBSCRIBED");
      });
    return () => {
      setLiveConnected(false);
      supabase.removeChannel(channel);
    };
  }, [ready]);

  const { alertsFor, severityOf, safetyMrns } = alerts;

  const rows = useMemo(() => {
    let list = patients.filter((p) => p.facility === facility);
    if (showOnlyMedsDue) {
      list = list.filter((p) => (p.medsDue ?? 0) > 0);
    }
    return list.filter(
      (p) =>
        matchesCensus([p.name, p.mrn, p.room, p.diagnosis, p.codedDiagnosis], query) &&
        matchesCensusFilter(
          {
            department: p.department,
            acuity: severityOf(boardPatient(p)),
            safetyAlert: safetyMrns.has(p.mrn),
            unreadLabs: p.unreadLabs,
            admittedAt: p.admittedAt,
            codeStatus: p.code,
          },
          censusFilter,
          vitalsNow,
        ),
    );
  }, [query, patients, showOnlyMedsDue, facility, censusFilter, severityOf, safetyMrns, vitalsNow]);

  const facilityPatients = useMemo(
    () => patients.filter((p) => p.facility === facility),
    [patients, facility],
  );

  // Counts the rows whose Clinical Alerts column has a critical alert, from the same alerts.
  const criticalAlertCount = useMemo(
    () =>
      facilityPatients.filter((p) => worstSeverity(alertsFor(boardPatient(p))) === "critical")
        .length,
    [facilityPatients, alertsFor],
  );

  const narrowed = query.trim() !== "" || isFiltered(censusFilter);

  if (!ready) {
    return (
      <div className="min-h-screen grid place-items-center">
        <Loader2 className="h-5 w-5 animate-spin text-teal" />
      </div>
    );
  }

  const handleDischarge = async (p: PatientRow) => {
    const prev = patients;
    setPatients((curr) => curr.filter((x) => x.mrn !== p.mrn));
    // Route through ghost-discharge-worker so the DISCHARGE_SUMMARY note,
    // real-data FHIR Composition and bed release all happen together.
    const result = await dischargePatientViaWorker({ mrn: p.mrn });
    if (!result.ok) {
      setPatients(prev);
      toast.error("Could not discharge", { description: result.reason ?? "unknown_error" });
      return;
    }
    toast.success("Patient discharged", { description: `${p.name} · ${p.mrn}` });
  };

  return (
    <main className="min-h-screen bg-background">
      <BoardHeader title="Status Board" subtitle={`${nurse.name} · ${nurse.ward}`} />
      <div className="sticky top-[var(--sim-strip-h)] z-10 border-b border-border bg-card">
        <div className="max-w-[1400px] mx-auto px-3 md:px-5 h-12 flex items-center gap-4">
          <div className="flex-1 max-w-md">
            <div className="flex items-center gap-2 h-9 rounded-md border border-input bg-background px-3 text-foreground focus-within:ring-2 focus-within:ring-ring transition">
              <Search className="h-4 w-4 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name, MRN, room, diagnosis…"
                aria-label="Search patients by name, MRN, room, chief complaint or diagnosis"
                className="w-full bg-transparent outline-none text-sm placeholder:text-muted-foreground"
              />
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-[1400px] mx-auto px-3 py-4 space-y-6 md:px-5 md:py-6">
        <CriticalResultsBadge facility={facility} />
        <section className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard
            icon={Users}
            label="Total Patients"
            value={
              <LoadingValue loading={loading} failed={!!fetchError}>
                {admittedFacilityCount}
              </LoadingValue>
            }
            tone="navy"
            info={`Live count of rows in the patients table where facility_name = "${facility}" AND status = "Admitted" — the same query the physician board uses, refreshed via realtime.`}
          />
          <StatCard
            icon={AlertTriangle}
            label="Critical Alerts"
            value={
              <LoadingValue loading={loading} failed={!!fetchError}>
                {criticalAlertCount}
              </LoadingValue>
            }
            tone={!loading && criticalAlertCount > 0 ? "red" : "navy"}
            sub={
              loading
                ? "Loading vital signs…"
                : "Critical vital signs or result, or a stroke, sepsis or STEMI alert"
            }
            info="Counts patients with at least one critical alert in the Clinical Alerts column below: SpO₂ < 90%, systolic BP > 180 or diastolic > 120, systolic BP < 90, temperature < 95°F or > 104°F, respiratory rate < 9 or > 29, heart rate < 40 or > 130, a critical result nobody has acknowledged, or a stroke, sepsis or STEMI alert. A patient whose vital signs have not loaded is not counted. The tile uses the same reading as each row."
          />
          <CohortCountsStrip facilityName={facility} variant="card" />
          <StatCard
            icon={BedDouble}
            label="Available Beds"
            value={<LoadingValue loading={!bedCounts}>{bedCounts?.available}</LoadingValue>}
            tone="teal"
            sub={
              !bedCounts
                ? "Counting beds · click to manage"
                : bedCounts.available === 0 && bedCounts.total > 0
                  ? `⚠ No empty beds available · 0 of ${bedCounts.total} open · click to manage`
                  : `${bedCounts.available} of ${bedCounts.total} beds open · click to manage`
            }
            warn={!!bedCounts && bedCounts.available === 0 && bedCounts.total > 0}
            interactive
            active={bedBoardOpen}
            onClick={() => setBedBoardOpen(true)}
            info={`Beds where bed_management.status = "Available" at ${facility}. Beds in "Cleaning" (60s terminal clean) or "Disinfecting" (extended isolation protocol) are NOT counted as available until the cycle completes.`}
          />
        </section>

        <section className="rounded-xl border border-border bg-card overflow-hidden shadow-[0_1px_0_rgba(15,23,42,0.04)]">
          <div className="flex flex-wrap items-center justify-between gap-x-4 px-5 py-2 min-h-12 border-b border-border bg-secondary/40">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-teal" />
              <h2 className="text-sm font-semibold tracking-tight">
                Floor Overview -&nbsp;{nurse.ward.split(" - ").pop()}
              </h2>
              <span className="text-xs text-muted-foreground">
                · {rows.length} of {facilityPatients.length} patients
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              {liveConnected ? (
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 animate-ping" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                </span>
              ) : (
                <span className="inline-flex h-2 w-2 rounded-full bg-slate-300" />
              )}
              Live · auto-refresh
              <span
                className={liveConnected ? "text-emerald-600 font-medium" : "text-muted-foreground"}
              >
                {liveConnected ? "· connected" : "· connecting…"}
              </span>
            </div>
          </div>

          <CensusFilterBar
            value={censusFilter}
            onChange={setCensusFilter}
            departments={departmentOptions(facilityPatients, censusFilter.department)}
            shown={rows.length}
            total={facilityPatients.length}
          />

          {alerts.problem && (
            <div className="px-5 py-2">
              <InlineError message={alerts.problem} />
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] font-sans border-collapse">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-[0.14em] text-slate-600 bg-slate-100 border-b border-slate-300">
                  <th className="px-3 py-2 font-bold">Room / Bed</th>
                  <th className="px-3 py-2 font-bold">MRN</th>
                  <th className="px-3 py-2 font-bold">Patient Name</th>
                  <th className="px-3 py-2 font-bold">Chief Complaint / Diagnosis</th>
                  <th className="px-3 py-2 font-bold">Admitted</th>
                  <th className="px-3 py-2 font-bold">Last Vitals</th>
                  <th className="px-3 py-2 font-bold">Clinical Alerts</th>
                  <th className="px-3 py-2 font-bold">Tasks</th>
                  <th className="px-3 py-2 font-bold text-right pr-4">Action</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={9} className="p-4">
                      <TableSkeleton rows={5} columns={9} />
                    </td>
                  </tr>
                )}
                {!loading && fetchError && (
                  <tr>
                    <td colSpan={9} className="px-5 py-10 text-center text-sm">
                      <div role="alert" className="inline-flex items-center gap-2 text-critical">
                        <AlertTriangle className="h-4 w-4" />
                        Unable to load patients — {fetchError}
                      </div>
                    </td>
                  </tr>
                )}
                {!loading && !fetchError && rows.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-5 py-8">
                      <EmptyState
                        title={narrowed ? "No matches" : "Floor census empty"}
                        action={
                          narrowed
                            ? {
                                label: "Clear search and filters",
                                onClick: () => {
                                  setQuery("");
                                  setCensusFilter(NO_FILTER);
                                },
                              }
                            : undefined
                        }
                        description={
                          narrowed
                            ? "No patient on this floor matches the search and filters."
                            : `No occupied beds at ${facility} right now — this list fills in automatically as patients are triaged and admitted.`
                        }
                      />
                    </td>
                  </tr>
                )}
                {!loading &&
                  !fetchError &&
                  rows.map((p, i) => {
                    const room = p.room?.trim() || "—";
                    const tasks = alerts.tasksOf(p.mrn);
                    const reading = lastVitals(p.vitals, vitalsNow);
                    const rowSeverity = severityOf(boardPatient(p));
                    return (
                      <tr
                        key={p.mrn}
                        className={cn(
                          "border-b border-slate-200 hover:bg-[var(--teal-soft)]/40 transition",
                          i % 2 === 1 ? "bg-slate-50/60" : "bg-white",
                          severityRowVariants({ severity: rowSeverity }),
                        )}
                      >
                        <td className="px-3 py-2 align-middle">
                          <span className="font-mono font-bold text-slate-900 tabular-nums text-[12.5px]">
                            {room}
                          </span>
                        </td>
                        <td className="px-3 py-2 align-middle font-mono text-slate-600 text-[12px]">
                          {p.mrn}
                        </td>
                        <td className="px-3 py-2 align-middle font-semibold text-slate-900">
                          {p.name}
                          <span className="ml-1.5 text-[11px] font-normal text-slate-500">
                            {p.age ? `${p.age}${p.sex ?? ""}` : ""}
                          </span>
                          <CodeStatusLine value={p.code} />
                        </td>
                        <td className="px-3 py-2 align-middle text-slate-700 max-w-[200px]">
                          <div className="truncate" title={p.diagnosis}>
                            {p.diagnosis || "—"}
                          </div>
                          {p.codedDiagnosis && p.codedDiagnosis !== p.diagnosis && (
                            <div
                              className="truncate text-[11px] text-slate-500"
                              title={p.codedDiagnosis}
                            >
                              {p.codedDiagnosis}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 align-middle font-mono tabular-nums text-[11.5px] text-slate-500 whitespace-nowrap">
                          {formatDateTime(p.admittedAt)}
                        </td>
                        <td className="px-3 py-2 align-middle">
                          <LastVitals reading={reading} />
                        </td>
                        <td className="px-3 py-2 align-middle">
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <ClinicalAlerts
                              alerts={alertsFor(boardPatient(p))}
                              safetyAlert={safetyMrns.has(p.mrn)}
                              complete={alerts.complete && !!reading}
                            />
                          </span>
                        </td>
                        <td
                          className="px-3 py-2 align-middle text-[11.5px] text-slate-700 max-w-[200px]"
                          data-testid="nursing-task-cell"
                        >
                          <div
                            className="truncate"
                            title={
                              tasks.length
                                ? tasks.map((t) => `${t.label} — ${t.dueHint}`).join("\n")
                                : undefined
                            }
                          >
                            {tasks.length ? nursingTaskCell(tasks) : p.task}
                          </div>
                        </td>
                        <td className="px-3 py-2 align-middle text-right pr-4">
                          <div className="inline-flex items-center gap-1.5">
                            <Link
                              to="/patient/$mrn"
                              params={{ mrn: p.mrn }}
                              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 h-7 text-[11px] font-semibold text-slate-700 hover:bg-navy hover:text-white hover:border-[var(--navy)] transition"
                            >
                              Open Chart
                              <ChevronRight className="h-3 w-3" />
                            </Link>
                            <button
                              {...gate("btn_discharge_patient", () => setDischarging(p))}
                              aria-label={`Discharge ${p.name}`}
                              className="inline-grid place-items-center h-7 w-7 rounded-md border border-slate-300 bg-white text-slate-500 hover:bg-red-50 hover:text-red-600 hover:border-red-200 transition disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <LogOut className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </section>

        <p className="text-[11px] text-muted-foreground">
          Signed in as {email}. Vitals shown are synthetic for design review — live device telemetry
          will replace this feed.
        </p>
      </div>

      {discharging && (
        <ConfirmDischargeDialog
          patient={discharging}
          onCancel={() => setDischarging(null)}
          onAuthorized={() => {
            const p = discharging;
            setDischarging(null);
            void handleDischarge(p);
          }}
        />
      )}
      {bedBoardOpen && (
        <BedManagementBoard facility={facility} onClose={() => setBedBoardOpen(false)} />
      )}
    </main>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  sub,
  tone,
  interactive,
  active,
  onClick,
  warn,
  info,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: ReactNode;
  sub?: string;
  tone: "navy" | "teal" | "red";
  interactive?: boolean;
  active?: boolean;
  onClick?: () => void;
  warn?: boolean;
  info?: string;
}) {
  const tones = {
    navy: "bg-navy text-white",
    teal: "bg-teal-fill text-white",
    red: "bg-red-600 text-white",
  } as const;
  const interactiveCls = interactive
    ? "cursor-pointer transition-shadow duration-200 hover:shadow-md"
    : "";
  const activeCls = active
    ? "ring-2 ring-[var(--teal)] border-teal bg-[var(--teal-soft)]/40 shadow-[0_0_0_4px_rgba(20,184,166,0.12)]"
    : "";
  return (
    <div
      className={`relative w-full text-left rounded-xl border border-border bg-card p-4 flex items-center gap-4 ${interactiveCls} ${activeCls}`}
    >
      <div className={`h-11 w-11 rounded-lg grid place-items-center ${tones[tone]}`}>
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <div className="text-xs uppercase tracking-wider text-muted-foreground">
          {interactive ? (
            // The button's click area is the whole card; the hint beside it stays a control of its own.
            <button
              type="button"
              onClick={onClick}
              aria-pressed={!!active}
              className="static min-h-0 uppercase tracking-wider before:absolute before:inset-0 before:rounded-xl focus-visible:outline-none focus-visible:before:outline-2 focus-visible:before:outline-ring"
            >
              {label}
            </button>
          ) : (
            label
          )}
          {info && <InfoHint className="relative ml-1.5" text={info} />}
          {interactive && (
            <span
              className={`ml-2 inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-semibold tracking-wider ${active ? "bg-teal-fill text-white" : "bg-secondary text-muted-foreground"}`}
            >
              {active ? "FILTER ON" : "FILTER"}
            </span>
          )}
        </div>
        <div className="flex items-baseline gap-2">
          <div className="text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
          {sub && (
            <div
              className={`text-xs truncate ${
                warn ? "text-red-600 font-semibold" : "text-muted-foreground"
              }`}
            >
              {sub}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
