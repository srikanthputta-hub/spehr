import { createFileRoute, useNavigate } from "@tanstack/react-router";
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
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { type CodeStatus } from "@/lib/patients";
import { useFacility, useActiveNurse } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { fetchWithTimeout } from "@/lib/async-timeout";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { dischargePatientViaWorker } from "@/lib/discharge-patient";
import { reconcileOrphanedBeds } from "@/lib/admit-patient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InlineError } from "@/components/common/InlineError";
import { CensusTable } from "@/components/nursing/CensusTable";
import { bannerAgeSex, bannerAllergies, bannerCodeStatus } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { EmptyState } from "@/components/common/EmptyState";
import { computeClinicalAlert, type AlertSeverity } from "@/lib/clinical-alert";
import type { VitalsPatient } from "@/lib/vitals";
import { currentVitals, useVitalsClock } from "@/hooks/useVitals";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import {
  loadBoardExtras,
  nursingTaskCell,
  type BoardExtras,
} from "../../supabase/functions/_shared/operations-uses";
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
  code: CodeStatus;
  /** Code status and allergies as recorded; the board words them like the chart banner. */
  codeStatus?: string | null;
  allergies?: string | null;
  environmentalAllergies?: string | null;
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
    code: normalizeCode(p.code_status),
    codeStatus: p.code_status,
    allergies: p.allergies,
    environmentalAllergies: p.environmental_allergies,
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
  const [alertMrns, setAlertMrns] = useState<Set<string>>(new Set());
  // Codes per admitted patient (patients.snomed_codes; conditions are read by
  // loadBoardExtras) and what the nursing_task / board_alert uses make of them.
  const [codeRows, setCodeRows] = useState<Array<{ mrn: string; snomed_codes: string[] | null }>>(
    [],
  );
  const [boardExtras, setBoardExtras] = useState<Map<string, BoardExtras>>(new Map());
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
              "mrn, first_name, last_name, age, gender, code_status, allergies, environmental_allergies, chief_complaint, diagnosis, room, hr, bp_systolic, bp_diastolic, spo2, rr, temp, meds_due_count, facility_name, unread_labs_alert, status, admission_time, snomed_codes, assigned_department",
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
          name: "Admission in progress",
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
      // Bed order, like the unit itself, so a patient keeps their place on the list.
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
                    room: p.room,
                    age: p.age,
                    sex: p.gender,
                    code: normalizeCode(p.code_status),
                    codeStatus: p.code_status,
                    allergies: p.allergies,
                    environmentalAllergies: p.environmental_allergies,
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
          loading ? "Loading vital signs…" : `${admittedFacilityCount} patients`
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
          now={vitalsNow}
          rows={rows.map((p) => {
            const extras = boardExtras.get(p.mrn);
            const { alert } = rowAlert(p);
            const diagnosis = p.codedDiagnosis || p.diagnosis || "—";
            return {
              mrn: p.mrn,
              name: p.name,
              ageSex: bannerAgeSex(p.age, p.sex),
              bed: p.room,
              code: bannerCodeStatus(p.codeStatus),
              allergies: bannerAllergies(p.allergies, p.environmentalAllergies),
              diagnosis,
              complaint: p.diagnosis && p.diagnosis !== diagnosis ? p.diagnosis : null,
              admittedAt: p.admittedAt,
              reading: currentVitals(p.vitals, vitalsNow),
              alerts: [
                ...(alertMrns.has(p.mrn)
                  ? [{ label: "Medication alert", severity: "critical" as const }]
                  : []),
                alert,
              ],
              due: extras?.tasks.length ? (
                <span title={extras.tasks.map((t) => `${t.label}, ${t.dueHint}`).join("\n")}>
                  {nursingTaskCell(extras.tasks)}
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
