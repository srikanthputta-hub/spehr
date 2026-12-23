import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { BoardHeader } from "@/components/BoardShell";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { type CodeStatus } from "@/lib/patients";
import { useFacility, useActiveNurse } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { fetchWithTimeout } from "@/lib/async-timeout";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { dischargePatientViaWorker } from "@/lib/discharge-patient";
import { reconcileOrphanedBeds } from "@/lib/admit-patient";
import { InfoHint } from "@/components/ui/info-hint";
import { StatusBadge } from "@/components/common/StatusBadge";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { EmptyState } from "@/components/common/EmptyState";
import { severityRowVariants } from "@/components/common/SeverityRow";
import { cn } from "@/lib/utils";
import { computeClinicalAlert, type AlertSeverity } from "@/lib/clinical-alert";
import { VITAL_INFO, type VitalKey, type VitalsPatient, type VitalsReading } from "@/lib/vitals";
import { currentVitals, useVitalsClock } from "@/hooks/useVitals";
import { VitalSign } from "@/components/patient/VitalSign";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import {
  loadBoardExtras,
  nursingTaskCell,
  type BoardExtras,
} from "../../supabase/functions/_shared/operations-uses";
import { titleHead } from "@/lib/page-title";
import { matchesCensus } from "@/lib/census-search";
import { ModalDialog } from "@/components/common/ModalDialog";
import { formatDateTime } from "@/lib/format";

export const Route = createFileRoute("/nursing-board")({
  head: titleHead("Status Board"),
  component: Dashboard,
});

const codeBadge: Record<CodeStatus, string> = {
  "Full Code": "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20",
  DNR: "bg-red-50 text-red-700 ring-1 ring-red-600/20",
  DNI: "bg-amber-50 text-amber-700 ring-1 ring-amber-600/20",
  Comfort: "bg-slate-100 text-slate-700 ring-1 ring-slate-600/20",
};

interface PatientRow {
  mrn: string;
  name: string;
  room: string | null;
  age: number;
  sex: string;
  code: CodeStatus;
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

function normalizeCode(s: string | null | undefined): CodeStatus {
  const v = (s ?? "").trim().toLowerCase();
  if (v === "dnr") return "DNR";
  if (v === "dni") return "DNI";
  if (v === "comfort") return "Comfort";
  return "Full Code";
}

// `reconcileOrphanedBeds` (releases beds whose `current_patient_mrn` no
// longer maps to an actively admitted patient) is shared from
// @/lib/admit-patient — it used to be duplicated here verbatim.

function ClinicalAlertPill(props: Parameters<typeof computeClinicalAlert>[0]) {
  const { label, status } = computeClinicalAlert(props);
  return <StatusBadge status={status} label={label} />;
}

const BOARD_VITALS: VitalKey[] = ["hr", "bp", "spo2", "rr", "temp"];

/** Live vitals for a row, each with its unit and H / L flag; "—" until the patient record has loaded. */
function LiveVitals({ reading }: { reading: VitalsReading | null }) {
  return (
    <div className="font-mono text-[11.5px] leading-tight tabular-nums whitespace-nowrap">
      {BOARD_VITALS.map((k) => (
        <div key={k}>
          <span className="text-slate-500">{VITAL_INFO[k].label} </span>
          <VitalSign reading={reading} vital={k} />
        </div>
      ))}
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
    code: normalizeCode(p.code_status),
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
  const [bedCounts, setBedCounts] = useState<{ available: number; total: number }>({
    available: 0,
    total: 0,
  });
  const [admittedFacilityCount, setAdmittedFacilityCount] = useState<number>(0);
  const [alertMrns, setAlertMrns] = useState<Set<string>>(new Set());
  // Codes per admitted patient (patients.snomed_codes; conditions are read by
  // loadBoardExtras) and what the nursing_task / board_alert uses make of them.
  const [codeRows, setCodeRows] = useState<Array<{ mrn: string; snomed_codes: string[] | null }>>(
    [],
  );
  const [boardExtras, setBoardExtras] = useState<Map<string, BoardExtras>>(new Map());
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

  useEffect(() => {
    if (!facility) return;
    let cancelled = false;
    const load = async () => {
      const { data } = await supabase
        .from("clinical_safety_alerts")
        .select("mrn")
        .eq("facility_name", facility)
        .eq("status", "Pending Review");
      if (!cancelled) setAlertMrns(new Set((data ?? []).map((r) => r.mrn)));
    };
    load();
    const ch = supabase
      .channel(`safety-alerts-board-${facility}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "clinical_safety_alerts",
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

  // Re-read only when the set of patients or their codes change (not on every
  // vitals update). No uses: the map stays empty and the board is as before.
  const codeKey = useMemo(
    () =>
      codeRows
        .map((r) => `${r.mrn}:${(r.snomed_codes ?? []).join(",")}`)
        .sort()
        .join("|"),
    [codeRows],
  );
  useEffect(() => {
    let cancelled = false;
    void loadBoardExtras(supabase, codeRows).then((m) => {
      if (!cancelled) setBoardExtras(m);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeKey]);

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
          code: "Full Code",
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
                    room: p.room,
                    age: p.age,
                    sex: p.gender,
                    code: normalizeCode(p.code_status),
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
          const row = toRow(payload.new as Database["public"]["Tables"]["patients"]["Row"]);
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

  // A row's own alert, and the severity that colours it: a pending safety alert is always critical.
  const rowAlert = useCallback(
    (p: PatientRow) => {
      const alert = computeClinicalAlert({
        dx: p.diagnosis,
        vitals: currentVitals(p.vitals, vitalsNow),
        coded: boardExtras.get(p.mrn)?.alert ?? null,
      });
      const rowSeverity: AlertSeverity = alertMrns.has(p.mrn) ? "critical" : alert.severity;
      return { alert, rowSeverity };
    },
    [vitalsNow, boardExtras, alertMrns],
  );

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
            acuity: rowAlert(p).rowSeverity,
            safetyAlert: alertMrns.has(p.mrn),
            unreadLabs: p.unreadLabs,
            admittedAt: p.admittedAt,
            codeStatus: p.code,
          },
          censusFilter,
          vitalsNow,
        ),
    );
  }, [query, patients, showOnlyMedsDue, facility, censusFilter, rowAlert, alertMrns, vitalsNow]);

  const facilityPatients = useMemo(
    () => patients.filter((p) => p.facility === facility),
    [patients, facility],
  );

  // Counts the rows whose own Clinical Alerts badge is critical, from the same reading at the same clock time.
  const criticalAlertCount = useMemo(
    () => facilityPatients.filter((p) => rowAlert(p).alert.severity === "critical").length,
    [facilityPatients, rowAlert],
  );

  const narrowed = query.trim() !== "" || isFiltered(censusFilter);

  if (!ready) {
    return (
      <div className="min-h-screen grid place-items-center">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--teal)]" />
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
        <section className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard
            icon={Users}
            label="Total Patients"
            value={`${admittedFacilityCount}`}
            tone="navy"
            info={`Live count of rows in the patients table where facility_name = "${facility}" AND status = "Admitted" — the same query the physician board uses, refreshed via realtime.`}
          />
          <StatCard
            icon={AlertTriangle}
            label="Critical Alerts"
            value={loading ? "—" : `${criticalAlertCount}`}
            tone={!loading && criticalAlertCount > 0 ? "red" : "navy"}
            sub={
              loading
                ? "Loading vital signs…"
                : "Critical vital signs or a stroke, sepsis or STEMI alert"
            }
            info="Counts patients whose Clinical Alerts badge below is currently critical: SpO₂ < 90%, systolic BP > 180 or diastolic > 120 (hypertensive crisis), systolic BP < 90 (hypotension), temp < 95°F (hypothermia), respiratory rate < 9 or > 29, or a critical diagnosis alert (stroke, sepsis, STEMI). A patient whose vital signs have not loaded is not counted. The tile uses the same reading as each row's badge."
          />
          <CohortCountsStrip facilityName={facility} variant="card" />
          <StatCard
            icon={BedDouble}
            label="Available Beds"
            value={`${bedCounts.available}`}
            tone="teal"
            sub={
              bedCounts.available === 0 && bedCounts.total > 0
                ? `⚠ No empty beds available · 0 of ${bedCounts.total} open · click to manage`
                : `${bedCounts.available} of ${bedCounts.total} beds open · click to manage`
            }
            warn={bedCounts.available === 0 && bedCounts.total > 0}
            interactive
            active={bedBoardOpen}
            onClick={() => setBedBoardOpen(true)}
            info={`Beds where bed_management.status = "Available" at ${facility}. Beds in "Cleaning" (60s terminal clean) or "Disinfecting" (extended isolation protocol) are NOT counted as available until the cycle completes.`}
          />
        </section>

        <section className="rounded-xl border border-border bg-card overflow-hidden shadow-[0_1px_0_rgba(15,23,42,0.04)]">
          <div className="flex flex-wrap items-center justify-between gap-x-4 px-5 py-2 min-h-12 border-b border-border bg-secondary/40">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[var(--teal)]" />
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

          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] font-sans border-collapse">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-[0.14em] text-slate-600 bg-slate-100 border-b border-slate-300">
                  <th className="px-3 py-2 font-bold">Room / Bed</th>
                  <th className="px-3 py-2 font-bold">MRN</th>
                  <th className="px-3 py-2 font-bold">Patient Name</th>
                  <th className="px-3 py-2 font-bold">Chief Complaint / Diagnosis</th>
                  <th className="px-3 py-2 font-bold">Admitted</th>
                  <th className="px-3 py-2 font-bold">Live Vitals</th>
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
                      <div className="inline-flex items-center gap-2 text-critical">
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
                    const extras = boardExtras.get(p.mrn);
                    const reading = currentVitals(p.vitals, vitalsNow);
                    const hasSafetyAlert = alertMrns.has(p.mrn);
                    const { rowSeverity } = rowAlert(p);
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
                          <LiveVitals reading={reading} />
                        </td>
                        <td className="px-3 py-2 align-middle">
                          <span className="inline-flex items-center gap-1.5">
                            <ClinicalAlertPill
                              dx={p.diagnosis}
                              vitals={reading}
                              coded={extras?.alert ?? null}
                            />
                            {hasSafetyAlert && (
                              <StatusBadge
                                status="critical"
                                label="🚨 Safety Alert"
                                title="Active clinical safety alert — pending review in Medical Dictionary → Safety Alerts"
                              />
                            )}
                          </span>
                        </td>
                        <td
                          className="px-3 py-2 align-middle text-[11.5px] text-slate-700 max-w-[200px]"
                          data-testid="nursing-task-cell"
                        >
                          <div
                            className="truncate"
                            title={
                              extras?.tasks.length
                                ? extras.tasks.map((t) => `${t.label} — ${t.dueHint}`).join("\n")
                                : undefined
                            }
                          >
                            {extras?.tasks.length ? nursingTaskCell(extras.tasks) : p.task}
                          </div>
                        </td>
                        <td className="px-3 py-2 align-middle text-right pr-4">
                          <div className="inline-flex items-center gap-1.5">
                            <Link
                              to="/patient/$mrn"
                              params={{ mrn: p.mrn }}
                              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 h-7 text-[11px] font-semibold text-slate-700 hover:bg-[var(--navy)] hover:text-white hover:border-[var(--navy)] transition"
                            >
                              Open Chart
                              <ChevronRight className="h-3 w-3" />
                            </Link>
                            <button
                              {...gate("btn_discharge_patient", () => setDischarging(p))}
                              aria-label={`Discharge ${p.name}`}
                              className="inline-grid place-items-center h-7 w-7 rounded-md border border-slate-300 bg-white text-slate-500 hover:bg-red-50 hover:text-red-600 hover:border-red-200 transition disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <Trash2 className="h-3 w-3" />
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
        <ConfirmDischargeModal
          patient={discharging}
          onCancel={() => setDischarging(null)}
          onConfirm={async () => {
            const p = discharging;
            setDischarging(null);
            await handleDischarge(p);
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
  value: string;
  sub?: string;
  tone: "navy" | "teal" | "red";
  interactive?: boolean;
  active?: boolean;
  onClick?: () => void;
  warn?: boolean;
  info?: string;
}) {
  const tones = {
    navy: "bg-[var(--navy)] text-white",
    teal: "bg-[var(--teal)] text-white",
    red: "bg-red-600 text-white",
  } as const;
  const interactiveCls = interactive
    ? "cursor-pointer transition-all duration-200 hover:scale-[1.02] hover:shadow-md active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)]/50"
    : "";
  const activeCls = active
    ? "ring-2 ring-[var(--teal)] border-[var(--teal)] bg-[var(--teal-soft)]/40 shadow-[0_0_0_4px_rgba(20,184,166,0.12)]"
    : "";
  const Comp = interactive ? "button" : "div";
  return (
    <Comp
      type={interactive ? "button" : undefined}
      onClick={onClick}
      aria-pressed={interactive ? !!active : undefined}
      className={`w-full text-left rounded-xl border border-border bg-card p-4 flex items-center gap-4 ${interactiveCls} ${activeCls}`}
    >
      <div className={`h-11 w-11 rounded-lg grid place-items-center ${tones[tone]}`}>
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <div className="text-xs uppercase tracking-wider text-muted-foreground">
          {label}
          {info && <InfoHint className="ml-1.5" text={info} />}
          {interactive && (
            <span
              className={`ml-2 inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-semibold tracking-wider ${active ? "bg-[var(--teal)] text-white" : "bg-secondary text-muted-foreground"}`}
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
    </Comp>
  );
}

function ConfirmDischargeModal({
  patient,
  onCancel,
  onConfirm,
}: {
  patient: PatientRow;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <ModalDialog
      title="Discharge patient?"
      icon={<Trash2 className="h-4 w-4 text-red-600" />}
      size="sm"
      onClose={onCancel}
      footer={
        <>
          <button
            onClick={onCancel}
            className="rounded-md border border-border bg-background px-3 h-9 text-xs font-medium hover:bg-secondary transition"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            className="inline-flex items-center gap-1.5 rounded-md bg-red-600 hover:bg-red-700 text-white px-3 h-9 text-xs font-semibold shadow-sm transition"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Discharge
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">
        Are you sure you want to discharge{" "}
        <span className="font-medium text-foreground">{patient.name}</span> ({patient.mrn})? This
        will remove them from the floor census.
      </p>
    </ModalDialog>
  );
}
