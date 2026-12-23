import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Activity,
  Brain,
  ClipboardList,
  Loader2,
  Send,
  Stethoscope,
  User,
  ArrowRightLeft,
} from "lucide-react";
import { BoardHeader } from "@/components/BoardShell";
import { CensusFilterBar } from "@/components/shell/CensusFilterBar";
import {
  NO_FILTER,
  departmentOptions,
  matchesCensusFilter,
  type CensusFilter,
} from "@/components/shell/census-filters";
import { computeClinicalAlert } from "@/lib/clinical-alert";
import {
  loadBoardExtras,
  type BoardExtras,
} from "../../supabase/functions/_shared/operations-uses";
import { ModuleRibbon, SectionHeader } from "@/components/ClinicalShell";
import { supabase } from "@/integrations/supabase/client";
import { useFacility, useActiveStaff } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { allergyList, allergySummary } from "@/lib/allergies";
import {
  differentialNote,
  presentingComplaint,
  scenarioForPatient,
} from "@/lib/clinical-scenarios";
import { vitalFlag, type VitalKey } from "@/lib/vitals";
import { currentVitals, useVitalsClock } from "@/hooks/useVitals";
import { VitalSign } from "@/components/patient/VitalSign";
import { getPatient as getSeedPatient } from "@/lib/patients";
import { dischargePatientViaWorker } from "@/lib/discharge-patient";
import { authorizeDischarge } from "@/lib/worklist-data";
import { CriticalResultsBadge } from "@/components/worklists/CriticalResultsBadge";
import { DischargeChecklist } from "@/components/worklists/DischargeChecklist";
import { MEDICATION_CATALOG, LAB_CATALOG } from "@/constants/clinical-catalog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OrderBasket } from "@/components/orders/OrderBasket";
import { OrdersDialog } from "@/components/patient/OrdersDialog";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import type { OrderPatient } from "@/lib/order-placement";
import { InfoHint } from "@/components/ui/info-hint";
import { OrderPanelPicker } from "@/components/physician/OrderPanelPicker";
import { RadiologyOrderPanel } from "@/components/physician/RadiologyOrderPanel";
import { PatientSafetyAlertQueue } from "@/components/physician/PatientSafetyAlertQueue";
import { fetchWithTimeout } from "@/lib/async-timeout";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { StatusBadge } from "@/components/common/StatusBadge";
import { TableSkeleton, CardSkeleton } from "@/components/common/LoadingSkeleton";
import { EmptyState } from "@/components/common/EmptyState";
import { titleHead } from "@/lib/page-title";
import { formatTime } from "@/lib/format";

const TRANSFER_DESTINATIONS = [
  "Memorial Hospital",
  "St. Jude Medical Center",
  "City General Infirmary",
  "County Health Pavilion",
  "Srik Health Clinic",
  "Outside Network",
] as const;

type Patient = {
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  age: number | null;
  gender: string | null;
  room: string | null;
  code_status: string | null;
  chief_complaint: string | null;
  diagnosis: string | null;
  hr: number | null;
  bp_systolic: number | null;
  bp_diastolic: number | null;
  spo2: number | null;
  rr: number | null;
  temp: number | null;
  admission_time: string | null;
  allergies: string | null;
  environmental_allergies: string | null;
  facility_name: string | null;
  status: string | null;
  assigned_department: string | null;
  unread_labs_alert: boolean | null;
  snomed_codes: string[] | null;
};

const PATIENT_COLUMNS =
  "mrn, first_name, last_name, age, gender, room, code_status, chief_complaint, diagnosis, hr, bp_systolic, bp_diastolic, spo2, rr, temp, admission_time, allergies, environmental_allergies, facility_name, status, assigned_department, unread_labs_alert, snomed_codes";

const CENSUS_VITALS: VitalKey[] = ["hr", "bp", "spo2"];

// Deterministic per-MRN catalog fallback. Mirrors the seed randomizer so
// every patient yields a stable 3-med / 2-lab payload even when the DB
// row has no attached arrays.
function seedHash(key: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return h >>> 0;
}
function pickN<T>(arr: readonly T[], n: number, seed: number): T[] {
  const idx = new Set<number>();
  let s = seed || 1;
  while (idx.size < Math.min(n, arr.length)) {
    s = (s * 1664525 + 1013904223) >>> 0;
    idx.add(s % arr.length);
  }
  return [...idx].map((i) => arr[i]);
}
function fallbackMedsFor(mrn: string) {
  return pickN(MEDICATION_CATALOG, 3, seedHash("med:" + mrn)).map((m) => ({
    name: m.name,
    dose: m.dose,
    route: m.route,
  }));
}
function fallbackLabsFor(mrn: string) {
  return pickN(LAB_CATALOG, 2, seedHash("lab:" + mrn)).map((l) => ({
    name: l.name,
    unit: l.unit,
    referenceRange: l.referenceRange,
  }));
}

const orderPatient = (p: Patient, facility: string | null): OrderPatient => ({
  mrn: p.mrn,
  name: [p.first_name, p.last_name].filter(Boolean).join(" ") || p.mrn,
  facility: p.facility_name ?? facility ?? "Memorial Hospital",
  indication: p.diagnosis || p.chief_complaint,
});

function PhysicianBoard() {
  const { facility, activeRole } = useFacility();
  const vitalsNow = useVitalsClock();
  const { can, gate } = useRolePermissions();
  const md = useActiveStaff("MD");
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedMrn, setSelectedMrn] = useState<string | null>(null);
  const [chartView, setChartView] = useState<"workspace" | "chart">("workspace");

  // The order window, opened from the clinical actions of any patient in the census
  const [orderingFor, setOrderingFor] = useState<Patient | null>(null);
  const automationEnabled = useAutomationEnabled();

  // AI DDx
  const [ddxLoading, setDdxLoading] = useState(false);
  const [ddx, setDdx] = useState<{ dx: string; likelihood: string; rationale: string }[] | null>(
    null,
  );

  // Referral / Transfer
  const [transferOpen, setTransferOpen] = useState(false);
  const [destination, setDestination] = useState<string>("Memorial Hospital");
  const [reason, setReason] = useState("");
  const [transferring, setTransferring] = useState(false);

  // Clinical Actions modal
  const [actionsMrn, setActionsMrn] = useState<string | null>(null);
  const [actionsView, setActionsView] = useState<"menu" | "note" | "discharge">("menu");
  const [noteText, setNoteText] = useState("");
  const [notePin, setNotePin] = useState("");
  const [savingProgressNote, setSavingProgressNote] = useState(false);
  const [disposition, setDisposition] = useState("Discharge to Home");
  const [dischargeLoading, setDischargeLoading] = useState(false);
  const [dischargeReady, setDischargeReady] = useState(false);
  const [dischargeReason, setDischargeReason] = useState("");
  const [alertMrns, setAlertMrns] = useState<Set<string>>(new Set());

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

  useEffect(() => {
    if (!actionsMrn) return;
    setActionsView("menu");
    setNoteText("");
    setNotePin("");
    setDisposition("Discharge to Home");
    setDischargeLoading(false);
    setDischargeReady(false);
    setDischargeReason("");
  }, [actionsMrn]);

  useEffect(() => {
    let active = true;
    (async () => {
      const { data, error } = await fetchWithTimeout(
        async () => {
          const res = await supabase
            .from("patients")
            .select(PATIENT_COLUMNS)
            .eq("status", "Admitted")
            .eq("facility_name", facility ?? "Memorial Hospital")
            .order("room", { ascending: true });
          return { data: res.data, error: res.error };
        },
        { data: [], error: null },
      );
      if (!active) return;
      if (error) {
        setError(error.message);
      } else {
        setPatients((data ?? []) as Patient[]);
        if (data && data.length > 0) setSelectedMrn((data[0] as Patient).mrn);
      }
      setLoading(false);
    })();

    const channel = supabase
      .channel(`physician-patients-${facility ?? "Memorial Hospital"}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "patients",
          // Scoped to the active facility, matching the sibling
          // `safety-alerts-board-${facility}` subscription above — without
          // this filter, a change to ANY patient at ANY facility in the
          // system triggered a full `patients` table refetch here.
          filter: `facility_name=eq.${facility ?? "Memorial Hospital"}`,
        },
        () => {
          supabase
            .from("patients")
            .select(PATIENT_COLUMNS)
            .eq("status", "Admitted")
            .eq("facility_name", facility ?? "Memorial Hospital")
            .order("room", { ascending: true })
            .then(({ data }) => {
              if (data) setPatients(data as Patient[]);
            });
        },
      )
      .subscribe();
    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [facility]);

  const activeFacilityName = facility ?? "Memorial Hospital";
  const allPatients = patients;
  const filteredPatients = allPatients.filter((p) => p.facility_name === activeFacilityName);

  // Coded alerts, read again only when the patients or their codes change, as on the nursing board.
  const [boardExtras, setBoardExtras] = useState<Map<string, BoardExtras>>(new Map());
  const codeKey = patients.map((p) => `${p.mrn}:${(p.snomed_codes ?? []).join(",")}`).join("|");
  useEffect(() => {
    let cancelled = false;
    void loadBoardExtras(supabase, patients).then((m) => {
      if (!cancelled) setBoardExtras(m);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeKey]);

  // Filters narrow the list only. The patient being ordered for stays selected even when filtered out of view.
  const [censusFilter, setCensusFilter] = useState<CensusFilter>(NO_FILTER);
  const listedPatients = filteredPatients.filter((p) =>
    matchesCensusFilter(
      {
        department: p.assigned_department,
        acuity: alertMrns.has(p.mrn)
          ? "critical"
          : computeClinicalAlert({
              dx: presentingComplaint(p.chief_complaint),
              vitals: currentVitals(p, vitalsNow),
              coded: boardExtras.get(p.mrn)?.alert ?? null,
            }).severity,
        safetyAlert: alertMrns.has(p.mrn),
        unreadLabs: p.unread_labs_alert,
        admittedAt: p.admission_time,
        codeStatus: p.code_status,
      },
      censusFilter,
      vitalsNow,
    ),
  );

  const selected = useMemo(
    () => filteredPatients.find((p) => p.mrn === selectedMrn) ?? null,
    [filteredPatients, selectedMrn],
  );

  useEffect(() => {
    if (selected) return;
    if (filteredPatients.length > 0) {
      setSelectedMrn(filteredPatients[0].mrn);
    } else {
      setSelectedMrn(null);
    }
  }, [filteredPatients, selected]);

  // Reset side panels when patient changes
  useEffect(() => {
    setDdx(null);
    setReason("");
    setDestination(TRANSFER_DESTINATIONS.find((d) => d !== facility) ?? "Outside Network");
  }, [selectedMrn]);

  const runDdx = async () => {
    if (!selected) return;
    setDdxLoading(true);
    setDdx(null);
    await new Promise((r) => setTimeout(r, 1400));
    setDdx(generateDdx(selected));
    setDdxLoading(false);
  };

  const submitTransfer = async () => {
    if (!selected) return;
    if (!reason.trim()) {
      toast.error("Clinical reason is required");
      return;
    }
    setTransferring(true);
    const patientName =
      [selected.first_name, selected.last_name].filter(Boolean).join(" ") || selected.mrn;
    const { error } = await supabase.from("patient_transfers").insert({
      patient_mrn: selected.mrn,
      patient_name: patientName,
      source_facility: md.facility,
      destination_facility: destination,
      requesting_physician: md.name,
      reason_for_transfer: reason.trim(),
      status: "Pending Approval",
    });
    setTransferring(false);
    if (error) {
      toast.error("Transfer request failed", { description: error.message });
      return;
    }
    toast.success("Referral submitted for administrative approval.");
    setReason("");
    setTransferOpen(false);
  };

  return (
    <main className="min-h-screen bg-slate-50">
      <BoardHeader
        title="Physician Workspace"
        subtitle={`${md.name} · ${md.ward} · Computerized Provider Order Entry`}
      />
      <ModuleRibbon
        module="EDM"
        context={`${facility} · CPOE`}
        stats={[
          { label: "Census", value: filteredPatients.length, tone: "info" },
          { label: "Selected", value: selected ? `Rm ${selected.room ?? "—"}` : "—" },
          { label: "Provider", value: md.name },
          { label: "View", value: chartView === "chart" ? "Chart" : "Workspace", tone: "good" },
        ]}
        right={
          selected ? (
            <div className="flex items-center rounded-sm overflow-hidden border border-cyan-700/60">
              <button
                onClick={() => setChartView("workspace")}
                className={`px-3 py-1 text-[10px] font-bold uppercase tracking-wider transition ${
                  chartView === "workspace"
                    ? "bg-cyan-500 text-slate-900"
                    : "bg-transparent text-cyan-100 hover:bg-cyan-900/40"
                }`}
              >
                Workspace
              </button>
              <button
                onClick={() => setChartView("chart")}
                className={`px-3 py-1 text-[10px] font-bold uppercase tracking-wider transition ${
                  chartView === "chart"
                    ? "bg-cyan-500 text-slate-900"
                    : "bg-transparent text-cyan-100 hover:bg-cyan-900/40"
                }`}
              >
                Patient Chart
              </button>
            </div>
          ) : null
        }
      />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 p-6">
        <div className="space-y-3 lg:col-span-3">
          <CriticalResultsBadge facility={facility} />
          <CohortCountsStrip facilityName={facility} />
        </div>
        <div className="lg:col-span-3 overflow-hidden rounded-lg border border-border">
          <CensusFilterBar
            value={censusFilter}
            onChange={setCensusFilter}
            departments={departmentOptions(
              filteredPatients.map((p) => ({ department: p.assigned_department })),
              censusFilter.department,
            )}
            shown={listedPatients.length}
            total={filteredPatients.length}
          />
        </div>
        {/* Patient list */}
        <aside className="lg:col-span-1">
          <div className="rounded-sm border border-slate-300 bg-white shadow-sm overflow-hidden">
            <SectionHeader
              title="Active Census"
              subtitle={`${facility}`}
              right={<span className="font-mono">{listedPatients.length}</span>}
            />
            <div className="max-h-[calc(100vh-160px)] overflow-y-auto divide-y divide-slate-100">
              {loading && (
                <div className="p-4">
                  <TableSkeleton rows={4} columns={3} />
                </div>
              )}
              {error && <div className="p-4 text-xs text-critical">Unable to load — {error}</div>}
              {!loading && filteredPatients.length === 0 && !error && (
                <EmptyState
                  className="border-0 py-8"
                  description={`No patients are currently admitted to ${facility}. Patients appear here once they're admitted and assigned a bed.`}
                />
              )}
              {!loading && filteredPatients.length > 0 && listedPatients.length === 0 && (
                <EmptyState
                  className="border-0 py-8"
                  title="No matches"
                  description="No patient in this census matches the filters."
                  action={{ label: "Clear filters", onClick: () => setCensusFilter(NO_FILTER) }}
                />
              )}
              {listedPatients.map((p) => {
                const active = p.mrn === selectedMrn;
                const reading = currentVitals(p, vitalsNow);
                const alert = CENSUS_VITALS.some((k) =>
                  vitalFlag(reading, k)?.startsWith("critical"),
                );
                return (
                  <button
                    key={p.mrn}
                    onClick={() => {
                      setSelectedMrn(p.mrn);
                      setActionsMrn(p.mrn);
                    }}
                    aria-label={`Select patient ${p.first_name ?? ""} ${p.last_name ?? ""}, room ${p.room ?? "unassigned"}, ${p.diagnosis || p.chief_complaint || "no diagnosis listed"}`}
                    className={`w-full text-left px-3 py-2.5 transition cursor-pointer ${
                      active
                        ? "bg-[#0c2340] text-white hover:bg-[#0c2340]/95"
                        : "hover:bg-slate-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-medium truncate">
                        {p.first_name} {p.last_name}
                      </div>
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                          active ? "bg-white/15 text-white" : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {p.room ?? "—"}
                      </span>
                    </div>
                    <div
                      className={`mt-0.5 text-[11px] truncate ${
                        active ? "text-white/75" : "text-slate-500"
                      }`}
                    >
                      {p.diagnosis || presentingComplaint(p.chief_complaint) || "—"}
                    </div>
                    <div
                      className={`mt-1 flex items-center gap-2 text-[10px] ${
                        active ? "text-white/80" : "text-slate-500"
                      }`}
                    >
                      <span>
                        HR <VitalSign reading={reading} vital="hr" unit={false} dark={active} />
                      </span>
                      <span>
                        BP <VitalSign reading={reading} vital="bp" unit={false} dark={active} />
                      </span>
                      <span>
                        SpO₂ <VitalSign reading={reading} vital="spo2" dark={active} />
                      </span>
                      {alert && (
                        <span
                          className={`ml-auto inline-flex items-center gap-0.5 font-semibold ${
                            active ? "text-amber-300" : "text-red-600"
                          }`}
                        >
                          <Activity className="h-3 w-3" /> alert
                        </span>
                      )}
                      {alertMrns.has(p.mrn) && (
                        <span className="ml-1.5 inline-flex items-center gap-1">
                          <StatusBadge status="critical" label="🚨 Safety Alert" />
                          <InfoHint text="An active row in clinical_safety_alerts with status = Pending Review. Blocks new medication orders for this patient until an admin resolves it in System Admin → Medical Dictionary → Safety Alerts (or the 45s SLA auto-resolves it). Not a vitals-threshold indicator." />
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        {/* CPOE workspace */}
        <section className="lg:col-span-2 space-y-4">
          {!selected ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-500">
              Select a patient from the census to open CPOE workspace.
            </div>
          ) : chartView === "chart" ? (
            <div className="rounded-sm border border-slate-300 bg-white shadow-sm overflow-hidden">
              <SectionHeader
                tone="teal"
                title={`Patient Chart — ${selected.first_name ?? ""} ${selected.last_name ?? ""}`}
                subtitle={`MRN ${selected.mrn} · Rm ${selected.room ?? "—"} · ${selected.diagnosis || selected.chief_complaint || "—"}`}
                right={
                  <a
                    href={`/patient/${selected.mrn}`}
                    target="_blank"
                    rel="noopener"
                    className="font-mono hover:underline"
                  >
                    OPEN FULL ↗
                  </a>
                }
              />
              <iframe
                key={selected.mrn}
                src={`/patient/${selected.mrn}`}
                title={`Patient Chart ${selected.mrn}`}
                className="w-full bg-white"
                style={{ height: "calc(100vh - 220px)", border: "0" }}
              />
            </div>
          ) : (
            <>
              {/* Demographic banner */}
              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center gap-6 px-5 py-4">
                  <div className="flex items-center gap-3">
                    <div className="grid place-items-center h-10 w-10 rounded-md bg-[#0c2340] text-white">
                      <User className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="text-base font-semibold text-slate-900 leading-tight">
                        {selected.first_name} {selected.last_name}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">{selected.mrn}</div>
                    </div>
                  </div>
                  <BannerStat
                    label="Age / Sex"
                    value={`${selected.age ?? "—"} ${selected.gender ?? ""}`}
                  />
                  <BannerStat label="Room" value={selected.room ?? "—"} />
                  <BannerStat
                    label="Code"
                    value={selected.code_status ?? "—"}
                    accent={
                      selected.code_status === "DNR" || selected.code_status === "DNI"
                        ? "amber"
                        : "default"
                    }
                  />
                  <BannerStat
                    label="Chief Complaint"
                    value={
                      selected.diagnosis || presentingComplaint(selected.chief_complaint) || "—"
                    }
                    wide
                  />
                  <BannerStat
                    label="Allergies"
                    value={allergySummary(selected)}
                    accent={allergyList(selected).length > 0 ? "amber" : "default"}
                    wide
                  />
                  <button
                    type="button"
                    {...gate("btn_refer_patient", () => setTransferOpen(true))}
                    className="ml-auto inline-flex items-center gap-2 rounded-md bg-amber-500 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-amber-600 transition disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <ArrowRightLeft className="h-4 w-4" />
                    🔄 Refer / Transfer Patient
                  </button>
                </div>
              </div>

              {/* CPOE form */}
              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
                  <div className="flex items-center gap-2">
                    <ClipboardList className="h-4 w-4 text-[#0c2340]" />
                    <h2 className="text-sm font-semibold text-slate-900">CPOE: Write New Orders</h2>
                  </div>
                  <span className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                    Pharmacist verifies medications
                  </span>
                </div>
                <div className="px-5 py-3">
                  <OrderBasket
                    key={selected.mrn}
                    patient={orderPatient(selected, facility)}
                    medStatus="PENDING_VERIFICATION"
                  />
                </div>
              </div>

              {/* Inline per-patient safety alerts — renders nothing when queue is clear */}
              <PatientSafetyAlertQueue mrn={selected.mrn} physicianName={md.name} />

              {/* Value-set–driven physician order panels */}
              <OrderPanelPicker patient={orderPatient(selected, facility)} />

              {/* Radiology / imaging order entry (placer → filler pattern) */}
              <RadiologyOrderPanel patient={orderPatient(selected, facility)} />

              {/* AI DDx */}
              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
                  <div className="flex items-center gap-2">
                    <Brain className="h-4 w-4 text-violet-600" />
                    <h2 className="text-sm font-semibold text-slate-900">
                      Rule-Based Differential Suggestions
                    </h2>
                  </div>
                  <button
                    onClick={runDdx}
                    disabled={ddxLoading}
                    className="inline-flex items-center gap-2 rounded-md border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-100 disabled:opacity-60"
                  >
                    {ddxLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Stethoscope className="h-3.5 w-3.5" />
                    )}
                    {ddxLoading ? "Looking up…" : "Suggest Differentials"}
                  </button>
                </div>
                <div className="p-5">
                  {ddxLoading && (
                    <div className="space-y-2">
                      <div className="text-xs text-slate-500 flex items-center gap-2">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Matching diagnosis/chief-complaint keywords…
                      </div>
                      <CardSkeleton lines={2} />
                    </div>
                  )}
                  {!ddxLoading && !ddx && (
                    <div className="text-xs text-slate-500">
                      Look up keyword-matched differential suggestions (not AI-generated) for{" "}
                      <span className="font-medium text-slate-700">
                        {selected.diagnosis ||
                          selected.chief_complaint ||
                          "the active presentation"}
                      </span>
                      .
                    </div>
                  )}
                  {ddx && (
                    <ol className="space-y-3">
                      {ddx.map((d, i) => (
                        <li
                          key={i}
                          className="rounded-md border border-slate-200 bg-slate-50/60 p-3"
                        >
                          <div className="flex items-center justify-between">
                            <div className="text-sm font-semibold text-slate-900">
                              {i + 1}. {d.dx}
                            </div>
                            <span className="text-[10px] uppercase tracking-[0.18em] text-violet-700 bg-violet-100 rounded px-1.5 py-0.5">
                              {d.likelihood}
                            </span>
                          </div>
                          <div className="mt-1 text-xs text-slate-600 leading-relaxed">
                            {d.rationale}
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      <Dialog open={transferOpen} onOpenChange={setTransferOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>🔄 Inter-Facility Referral / Transfer</DialogTitle>
            <DialogDescription>
              Route this patient to another facility in the S.P.E.H.R. network or an outside
              provider for continued care.
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <div className="space-y-4">
              <div className="rounded-md bg-slate-50 border border-slate-200 px-4 py-3">
                <div className="text-xs uppercase tracking-[0.18em] text-slate-500">Patient</div>
                <div className="text-sm font-semibold text-slate-900">
                  {selected.first_name} {selected.last_name}
                </div>
                <div className="text-xs font-mono text-slate-500">
                  MRN {selected.mrn} · Source: {md.facility}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Destination Facility</Label>
                <select
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0c2340]/30"
                >
                  {TRANSFER_DESTINATIONS.map((d) => (
                    <option key={d} value={d} disabled={d === md.facility}>
                      {d}
                      {d === md.facility ? " (current)" : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label>Clinical Reason for Referral</Label>
                <Textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Requires Level I trauma services unavailable at current facility…"
                  rows={4}
                />
              </div>
              <div className="text-[11px] text-slate-500">
                Requesting Physician: <span className="font-medium text-slate-700">{md.name}</span>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setTransferOpen(false)}
              disabled={transferring}
            >
              Cancel
            </Button>
            <Button
              onClick={submitTransfer}
              disabled={transferring || !selected || destination === md.facility}
              className="bg-[#0c2340] hover:bg-[#0c2340]/90"
            >
              {transferring ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              Submit Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {orderingFor && (
        <OrdersDialog
          patient={orderPatient(orderingFor, facility)}
          automationEnabled={automationEnabled}
          medStatus="PENDING_VERIFICATION"
          onClose={() => setOrderingFor(null)}
        />
      )}

      {/* Clinical Actions Modal */}
      <Dialog
        open={!!actionsMrn}
        onOpenChange={(o) => {
          if (!o) setActionsMrn(null);
        }}
      >
        <DialogContent className="sm:max-w-xl">
          {(() => {
            const p = filteredPatients.find((x) => x.mrn === actionsMrn);
            if (!p) return null;
            const reading = currentVitals(p, vitalsNow);
            const fullName = [p.first_name, p.last_name].filter(Boolean).join(" ") || p.mrn;
            return (
              <>
                <DialogHeader>
                  <DialogTitle className="text-lg">Clinical Actions: {fullName}</DialogTitle>
                  <DialogDescription>
                    Select a clinical action to perform for this patient.
                  </DialogDescription>
                </DialogHeader>

                {/* Context Header */}
                <div className="rounded-md border border-slate-200 bg-slate-50 p-4">
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                        MRN
                      </div>
                      <div className="font-mono text-slate-900">{p.mrn}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                        Room
                      </div>
                      <div className="text-slate-900">{p.room ?? "—"}</div>
                    </div>
                    <div className="col-span-2">
                      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                        Chief Complaint
                      </div>
                      <div className="text-slate-900">
                        {presentingComplaint(p.chief_complaint) || p.diagnosis || "—"}
                      </div>
                    </div>
                    <div className="col-span-2">
                      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                        Allergies
                      </div>
                      <div
                        className={
                          allergyList(p).length > 0
                            ? "font-semibold text-critical"
                            : "text-slate-900"
                        }
                      >
                        {allergySummary(p)}
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-200 pt-3">
                    <VitalChip label="HR" value={<VitalSign reading={reading} vital="hr" />} />
                    <VitalChip label="BP" value={<VitalSign reading={reading} vital="bp" />} />
                    <VitalChip label="SpO₂" value={<VitalSign reading={reading} vital="spo2" />} />
                  </div>
                </div>

                {/* Rule-based text from the clinical scenario library, not a signed note */}
                <div className="rounded-md border border-purple-300 bg-purple-50/70 p-3">
                  <div className="mb-1.5">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-purple-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                      <Brain className="h-3 w-3" /> Consult Note · Decision support, unsigned
                    </span>
                  </div>
                  <p className="text-[12px] leading-relaxed text-purple-950 whitespace-pre-wrap">
                    {differentialNote(p)}
                  </p>
                </div>

                {/* Action Buttons */}
                {actionsView === "menu" && (
                  <>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <button
                        type="button"
                        {...gate("btn_create_med_order", () => {
                          setActionsMrn(null);
                          setOrderingFor(p);
                        })}
                        className="flex flex-col items-center justify-center gap-1 rounded-md bg-[#0c2340] px-4 py-4 text-sm font-semibold text-white shadow-sm hover:bg-[#0c2340]/90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="text-xl">💊</span>
                        <span className="text-center leading-tight">Order Medication</span>
                      </button>
                      <button
                        type="button"
                        {...gate("btn_order_labs", () => {
                          setActionsMrn(null);
                          setOrderingFor(p);
                        })}
                        className="flex flex-col items-center justify-center gap-1 rounded-md bg-[#0c2340] px-4 py-4 text-sm font-semibold text-white shadow-sm hover:bg-[#0c2340]/90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="text-xl">🧪</span>
                        <span className="text-center leading-tight">
                          Order Laboratory Evaluation
                        </span>
                      </button>
                      <button
                        type="button"
                        {...gate("btn_esign_note", () => setActionsView("note"))}
                        className="flex flex-col items-center justify-center gap-1 rounded-md bg-[#0c2340] px-4 py-4 text-sm font-semibold text-white shadow-sm hover:bg-[#0c2340]/90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="text-xl">✍️</span>
                        <span className="text-center leading-tight">
                          Write & E-Sign Progress Note
                        </span>
                      </button>
                      <button
                        type="button"
                        {...gate("btn_discharge_patient", () => setActionsView("discharge"))}
                        className="flex flex-col items-center justify-center gap-1 rounded-md bg-[#0c2340] px-4 py-4 text-sm font-semibold text-white shadow-sm hover:bg-[#0c2340]/90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="text-xl">🚪</span>
                        <span className="text-center leading-tight">
                          Discharge / Transfer Patient
                        </span>
                      </button>
                    </div>
                    <DialogFooter>
                      <Button type="button" variant="outline" onClick={() => setActionsMrn(null)}>
                        Cancel
                      </Button>
                    </DialogFooter>
                  </>
                )}

                {actionsView === "note" && (
                  <div className="space-y-4">
                    <div>
                      <Label className="text-xs uppercase tracking-wider text-slate-500">
                        Progress Note
                      </Label>
                      <Textarea
                        value={noteText}
                        onChange={(e) => setNoteText(e.target.value)}
                        rows={5}
                        placeholder="Subjective, objective, assessment, plan…"
                        className="mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-xs uppercase tracking-wider text-slate-500">
                        Master PIN (1234)
                      </Label>
                      <Input
                        type="password"
                        value={notePin}
                        onChange={(e) => setNotePin(e.target.value)}
                        placeholder="••••"
                        className="mt-1"
                      />
                    </div>
                    <DialogFooter className="gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setActionsView("menu")}
                      >
                        Back
                      </Button>
                      <Button
                        type="button"
                        onClick={async () => {
                          if (!noteText.trim()) {
                            toast.error("Note body is required");
                            return;
                          }
                          if (notePin !== "1234") {
                            toast.error("Invalid Master PIN");
                            return;
                          }
                          setSavingProgressNote(true);
                          const { error } = await supabase.from("provider_notes").insert({
                            patient_mrn: p.mrn,
                            author_name: md.name,
                            author_role: md.roleLabel,
                            author_id: md.name,
                            note_type: "Progress Note",
                            content: noteText.trim(),
                            signed_at: new Date().toISOString(),
                            created_by_type: "human",
                          });
                          setSavingProgressNote(false);
                          if (error) {
                            toast.error("Failed to save progress note", {
                              description: error.message,
                            });
                            return;
                          }
                          toast.success("Progress note signed & locked", {
                            description: `For ${fullName} (${p.mrn})`,
                          });
                          setNoteText("");
                          setNotePin("");
                          setActionsMrn(null);
                        }}
                        disabled={savingProgressNote}
                      >
                        {savingProgressNote && <Loader2 className="h-4 w-4 animate-spin" />}
                        Sign & Lock Note
                      </Button>
                    </DialogFooter>
                  </div>
                )}

                {actionsView === "discharge" && (
                  <div className="space-y-4">
                    <div>
                      <Label className="text-xs uppercase tracking-wider text-slate-500">
                        Disposition
                      </Label>
                      <select
                        value={disposition}
                        onChange={(e) => setDisposition(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0c2340]/30"
                      >
                        <option>Discharge to Home</option>
                        <option>Transfer to ICU</option>
                        <option>Transfer to SNF</option>
                      </select>
                    </div>
                    <DischargeChecklist mrn={p.mrn} role="MD" onReady={setDischargeReady} />
                    <div>
                      <Label htmlFor="disposition-reason">Reason (required)</Label>
                      <Input
                        id="disposition-reason"
                        value={dischargeReason}
                        onChange={(e) => setDischargeReason(e.target.value)}
                        placeholder="For example: goals met, stable on oral treatment"
                        className="mt-1"
                      />
                    </div>
                    <DialogFooter className="gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setActionsView("menu")}
                      >
                        Back
                      </Button>
                      <Button
                        type="button"
                        disabled={dischargeLoading || !dischargeReady || !dischargeReason.trim()}
                        onClick={async () => {
                          const mrn = p.mrn;
                          setDischargeLoading(true);
                          try {
                            await authorizeDischarge(mrn, `${disposition}: ${dischargeReason}`, {
                              name: md.name,
                              role: "MD",
                            });
                          } catch (error) {
                            toast.error("Discharge stopped", {
                              description: error instanceof Error ? error.message : undefined,
                            });
                            setDischargeLoading(false);
                            return;
                          }
                          try {
                            // Delegate to ghost-discharge-worker: builds the
                            // rich narrative from real medication_orders /
                            // lab_orders, inserts the DISCHARGE_SUMMARY note,
                            // updates patients + bed_management, and rebuilds
                            // + pushes the FHIR Composition/DocumentReference
                            // to Medblocks. No forked client-side narrative.
                            const result = await dischargePatientViaWorker({ mrn });
                            if (!result.ok) {
                              console.error("Discharge worker failed:", result.reason);
                              toast.error(`Discharge summary failed for ${fullName}`, {
                                description:
                                  result.reason ??
                                  "The discharge service returned an error — the patient record was not updated.",
                              });
                              return;
                            }
                            setPatients((prev) => prev.filter((x) => x.mrn !== mrn));
                            if (selectedMrn === mrn) setSelectedMrn(null);
                            toast.success("Discharge summary completed and signed.", {
                              description: `${fullName} → ${disposition}`,
                              style: {
                                background: "#6b21a8",
                                color: "#fff",
                                border: "1px solid #7e22ce",
                              },
                            });
                          } catch (error) {
                            console.error("Discharge Summary Error:", error);
                            toast.error(`Discharge summary error for ${fullName}`, {
                              description:
                                error instanceof Error
                                  ? error.message
                                  : "Unexpected error while generating discharge summary.",
                            });
                          } finally {
                            setDischargeLoading(false);
                            setActionsMrn(null);
                          }
                        }}
                      >
                        {dischargeLoading ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Generating discharge summary...
                          </>
                        ) : (
                          "Process Disposition"
                        )}
                      </Button>
                    </DialogFooter>
                  </div>
                )}
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </main>
  );
}

function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={`block ${className ?? ""}`}>
      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500 mb-1">{label}</div>
      {children}
    </label>
  );
}

function VitalChip({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-center">
      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">{label}</div>
      <div className="text-sm font-semibold text-slate-900">{value}</div>
    </div>
  );
}

function BannerStat({
  label,
  value,
  wide,
  accent = "default",
}: {
  label: string;
  value: string;
  wide?: boolean;
  accent?: "default" | "amber";
}) {
  return (
    <div className={wide ? "min-w-40 flex-1" : ""}>
      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">{label}</div>
      <div
        className={`text-sm font-medium ${wide ? "break-words" : "truncate"} ${
          accent === "amber" ? "text-amber-700" : "text-slate-900"
        }`}
      >
        {value}
      </div>
    </div>
  );
}

function generateDdx(p: Patient): { dx: string; likelihood: string; rationale: string }[] {
  const scenario = scenarioForPatient(p);
  if (scenario) return scenario.care.differential;
  return [
    {
      dx: "Undifferentiated Acute Illness",
      likelihood: "Moderate",
      rationale:
        "Broad presentation; obtain CBC, CMP, lactate, UA, and CXR to narrow the differential.",
    },
    {
      dx: "Electrolyte / Metabolic Derangement",
      likelihood: "Moderate",
      rationale:
        "Check Na, K, Mg, Ca, glucose, and renal function to exclude reversible contributors.",
    },
    {
      dx: "Medication-Related Adverse Effect",
      likelihood: "Low-Moderate",
      rationale:
        "Reconcile home and inpatient medications for interactions or new agents temporally linked to symptoms.",
    },
  ];
}

export const Route = createFileRoute("/physician-board")({
  head: titleHead("Physician Workspace"),
  component: PhysicianBoard,
});
