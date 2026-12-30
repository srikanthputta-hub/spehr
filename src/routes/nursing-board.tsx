import { createFileRoute } from "@tanstack/react-router";
import { BoardHeader } from "@/components/BoardShell";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { allergyStatus, type ChartedAllergy } from "@/lib/allergies";
import { codeStatus } from "@/lib/code-status";
import { useFacility, useActiveNurse } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { dischargePatientViaWorker } from "@/lib/discharge-patient";
import { reconcileOrphanedBeds } from "@/lib/admit-patient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InlineError } from "@/components/common/InlineError";
import { CensusTable } from "@/components/nursing/CensusTable";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { EmptyState } from "@/components/common/EmptyState";
import { worstSeverity } from "@/lib/clinical-alert";
import { useBoardAlerts, type BoardPatient } from "@/hooks/useBoardAlerts";
import { lastVitals, type VitalsPatient } from "@/lib/vitals";
import { useChartMarkers } from "@/hooks/useChartMarkers";
import { useVitalsClock } from "@/hooks/useVitals";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { nursingTaskCell } from "../../supabase/functions/_shared/operations-uses";
import { titleHead } from "@/lib/page-title";
import { matchesCensus } from "@/lib/census-search";
import { ConfirmDischargeDialog } from "@/components/worklists/ConfirmDischargeDialog";
import { CriticalResultsBadge } from "@/components/worklists/CriticalResultsBadge";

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
  allergies: string | null;
  environmental_allergies: string | null;
  /** The allergies table for this patient; null until it has been read. */
  charted: ChartedAllergy[] | null;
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

const boardPatient = (p: PatientRow): BoardPatient => ({
  mrn: p.mrn,
  chief_complaint: p.diagnosis,
  diagnosis: p.codedDiagnosis ?? null,
  vitals: p.vitals,
});

type ToRowPatient = Pick<
  Database["public"]["Tables"]["patients"]["Row"],
  | "mrn"
  | "first_name"
  | "last_name"
  | "room"
  | "age"
  | "gender"
  | "code_status"
  | "allergies"
  | "environmental_allergies"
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
    name: listName(p),
    room: p.room,
    age: p.age,
    sex: p.gender,
    code: p.code_status,
    allergies: p.allergies,
    environmental_allergies: p.environmental_allergies,
    charted: null,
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
  const { facility } = useFacility();
  const nurse = useActiveNurse();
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
  const [admittedFacilityCount, setAdmittedFacilityCount] = useState<number | null>(null);
  // Codes per admitted patient (patients.snomed_codes); conditions are read by useBoardAlerts.
  const [codeRows, setCodeRows] = useState<Array<{ mrn: string; snomed_codes: string[] | null }>>(
    [],
  );
  const vitalsNow = useVitalsClock();
  const { can } = useRolePermissions("RN");

  useEffect(() => {
    supabase.auth.getSession().then(() => {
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
      if (!cancelled && count !== null) setAdmittedFacilityCount(count);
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
  const markers = useChartMarkers(
    codeRows.map((p) => p.mrn),
    vitalsNow,
  );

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
        { data: null, error: DATABASE_TIMEOUT },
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
      const [{ data, error }, { data: charted }] = await Promise.all([
        fetchWithTimeout(
          async () => {
            const res = await supabase
              .from("patients")
              .select(
                "mrn, first_name, last_name, age, gender, code_status, allergies, environmental_allergies, chief_complaint, diagnosis, room, hr, bp_systolic, bp_diastolic, spo2, rr, temp, meds_due_count, facility_name, unread_labs_alert, status, admission_time, snomed_codes, assigned_department",
              )
              .in("mrn", mrns);
            return { data: res.data, error: res.error };
          },
          { data: null, error: DATABASE_TIMEOUT },
        ),
        // No answer stays null: an allergy list that was not read must not look like an empty one.
        fetchWithTimeout<{ data: (ChartedAllergy & { mrn: string | null })[] | null }>(
          async () => {
            const res = await supabase
              .from("allergies")
              .select("mrn, substance, reaction")
              .eq("status", "active")
              .in("mrn", mrns);
            return { data: res.error ? null : res.data };
          },
          { data: null },
        ),
      ]);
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
          return {
            ...row,
            room: bed.room,
            facility,
            charted: charted?.filter((c) => c.mrn === mrn) ?? null,
          };
        }
        return {
          mrn,
          name: "Initializing…",
          room: bed.room,
          age: 0,
          sex: "",
          code: null,
          allergies: null,
          environmental_allergies: null,
          charted: null,
          diagnosis: "Awaiting intake",
          vitals: null,
          task: "—",
          medsDue: 0,
          facility,
          unreadLabs: false,
          admittedAt: null,
        };
      });
      // Bed order, as the unit is walked.
      rows.sort((a, b) => (a.room ?? "").localeCompare(b.room ?? "", undefined, { numeric: true }));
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
                    name: listName(p),
                    // The room stays the assigned bed: patients.room can be out of date.
                    age: p.age,
                    sex: p.gender,
                    code: p.code_status,
                    allergies: p.allergies,
                    environmental_allergies: p.environmental_allergies,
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
      <BoardHeader
        title="Status Board"
        subtitle={`${nurse.ward} · ${
          loading || admittedFacilityCount === null
            ? "Loading vital signs…"
            : `${admittedFacilityCount} patients`
        }`}
        actions={
          <>
            {!loading && criticalAlertCount > 0 && (
              <span
                className="text-xs font-bold text-critical max-md:hidden"
                title="Patients whose worst alert is critical: a vital sign in the critical range, or a stroke, sepsis or STEMI alert"
              >
                {criticalAlertCount} critical
              </span>
            )}
            <CohortCountsStrip facilityName={facility} variant="pill" />
            <Button size="sm" variant="outline" onClick={() => setBedBoardOpen(true)}>
              {bedCounts
                ? `Beds: ${bedCounts.available} of ${bedCounts.total} open`
                : "Counting beds…"}
            </Button>
          </>
        }
      />
      <CriticalResultsBadge facility={facility} />
      {(alerts.problem || markers.problem) && (
        <div className="border-b border-line bg-surface px-3 py-1">
          <InlineError message={[alerts.problem, markers.problem].filter(Boolean).join(" ")} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-1">
        <Input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search this unit"
          aria-label="Search patients by name, MRN, room, chief complaint or diagnosis"
          className="h-7 w-full text-xs sm:w-56"
        />
        <CensusFilterBar
          value={censusFilter}
          onChange={setCensusFilter}
          departments={departmentOptions(facilityPatients, censusFilter.department)}
          shown={rows.length}
          total={facilityPatients.length}
        />
        <span className="ml-auto text-xs text-ink-3 max-sm:hidden">
          {liveConnected ? "Updates live" : "Connecting…"}
        </span>
      </div>
      <div className="overflow-x-auto">
        <CensusTable
          alertsComplete={alerts.complete}
          now={vitalsNow}
          rows={rows.map((p) => {
            const tasks = alerts.tasksOf(p.mrn);
            const diagnosis = p.codedDiagnosis || p.diagnosis || "—";
            return {
              mrn: p.mrn,
              name: p.name,
              ageSex: bannerAgeSex(p.age, p.sex),
              bed: p.room,
              code: codeStatus(p.code),
              allergies: allergyStatus(p, p.charted),
              diagnosis,
              complaint: p.diagnosis && p.diagnosis !== diagnosis ? p.diagnosis : null,
              admittedAt: p.admittedAt,
              reading: lastVitals(p.vitals, vitalsNow),
              alerts: [
                ...(safetyMrns.has(p.mrn)
                  ? [{ label: "Medication alert", severity: "critical" as const }]
                  : []),
                ...alertsFor(boardPatient(p)),
              ],
              markers: markers.markersOf(p.mrn),
              criticals: alerts.criticalsOf(p.mrn),
              due: tasks.length ? (
                <span title={tasks.map((t) => `${t.label}, ${t.dueHint}`).join("\n")}>
                  {nursingTaskCell(tasks)}
                </span>
              ) : null,
            };
          })}
          onDischarge={(mrn) => {
            const p = rows.find((r) => r.mrn === mrn);
            const allowed = can("btn_discharge_patient");
            return {
              disabled: !allowed,
              title: allowed ? undefined : "Your role cannot discharge patients",
              onClick: () => p && setDischarging(p),
            };
          }}
          empty={
            loading ? (
              <TableSkeleton rows={12} columns={9} />
            ) : fetchError ? (
              <InlineError message={`Unable to load patients: ${fetchError}`} />
            ) : rows.length === 0 ? (
              <EmptyState
                title={narrowed ? "No matches" : "No patients on this unit"}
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
                    ? "No patient on this unit matches the search and filters."
                    : `No occupied beds at ${facility} right now. Patients appear here as they are admitted.`
                }
              />
            ) : undefined
          }
        />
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
