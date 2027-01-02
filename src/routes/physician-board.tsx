import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Brain,
  ClipboardList,
  Loader2,
  LogOut,
  Send,
  Stethoscope,
  User,
  ArrowRightLeft,
} from "lucide-react";
import { BoardHeader } from "@/components/BoardShell";
import { codeStatus } from "@/lib/code-status";
import { useBoardAlerts, type BoardPatient } from "@/hooks/useBoardAlerts";
import { useAllergyStatus } from "@/hooks/useAllergyStatus";
import { ClinicalAlerts } from "@/components/patient/ClinicalAlerts";
import { InlineError } from "@/components/common/InlineError";
import { ModuleRibbon, SectionHeader } from "@/components/ClinicalShell";
import { supabase } from "@/integrations/supabase/client";
import { useFacility, useActiveStaff } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import {
  differentialNote,
  presentingComplaint,
  scenarioForPatient,
} from "@/lib/clinical-scenarios";
import { lastVitals } from "@/lib/vitals";
import { useVitalsClock } from "@/hooks/useVitals";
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
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { readFailed } from "@/lib/read-error";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { CardSkeleton, LoadingValue, TableSkeleton } from "@/components/common/LoadingSkeleton";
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

/**
 * The only disposition this page can carry out. A move to another facility is a transfer request, which an
 * administrator approves; a move to another unit or to a nursing facility is not supported, so it is not offered.
 */
const DISPOSITION = "Discharge to Home";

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

const boardPatient = (p: Patient): BoardPatient => ({
  mrn: p.mrn,
  chief_complaint: presentingComplaint(p.chief_complaint),
  diagnosis: p.diagnosis,
  vitals: p,
});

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
  /** Why the latest read of the census failed. Patients already on screen stay. */
  const [error, setError] = useState<string | null>(null);
  const reload = useRef(() => {});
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
  const [dischargeLoading, setDischargeLoading] = useState(false);
  const [dischargeReady, setDischargeReady] = useState(false);
  const [dischargeReason, setDischargeReason] = useState("");

  useEffect(() => {
    if (!actionsMrn) return;
    setActionsView("menu");
    setNoteText("");
    setNotePin("");
    setDischargeLoading(false);
    setDischargeReady(false);
    setDischargeReason("");
  }, [actionsMrn]);

  useEffect(() => {
    let active = true;
    // Another facility is a new census: loading, not the previous one's error or "nobody is admitted".
    setLoading(true);
    setError(null);
    const load = async () => {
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
        { data: null, error: DATABASE_TIMEOUT },
      );
      if (!active) return;
      if (error) {
        setError(readFailed("The census", error));
      } else {
        setPatients((data ?? []) as Patient[]);
        setError(null);
      }
      setLoading(false);
    };
    reload.current = load;
    void load();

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
        () => void load(),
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

  // After a failed read the patients of an earlier one stay, but "nobody" is not repeated.
  const censusCount = (
    <LoadingValue
      loading={loading && filteredPatients.length === 0}
      failed={!!error && filteredPatients.length === 0}
    >
      {filteredPatients.length}
    </LoadingValue>
  );

  const alerts = useBoardAlerts(activeFacilityName, patients, vitalsNow);
  const { alertsFor, safetyMrns } = alerts;

  const selected = useMemo(
    () => filteredPatients.find((p) => p.mrn === selectedMrn) ?? null,
    [filteredPatients, selectedMrn],
  );

  // The patient left the census: orders must never move on to somebody else, so nobody is selected.
  useEffect(() => {
    if (!loading && selectedMrn && !selected) setSelectedMrn(null);
  }, [loading, selectedMrn, selected]);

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
        title={`Physician Workspace: ${md.name} | ${md.facility}`}
        badge="Provider · MD"
        subtitle={`${md.ward} · Computerized Provider Order Entry`}
      />
      <ModuleRibbon
        module="EDM"
        context={`${facility} · CPOE`}
        stats={[
          { label: "Census", value: censusCount, tone: "info" },
          { label: "Selected", value: selected ? `Rm ${selected.room ?? "—"}` : "—" },
          { label: "Provider", value: md.name },
          { label: "View", value: chartView === "chart" ? "Chart" : "Workspace", tone: "good" },
        ]}
        right={
          selected ? (
            <div className="flex min-h-7 items-stretch rounded-md overflow-hidden border border-cyan-700/60">
              <button
                type="button"
                onClick={() => setChartView("workspace")}
                aria-pressed={chartView === "workspace"}
                className={`px-3 text-[11px] font-bold uppercase tracking-wider transition ${
                  chartView === "workspace"
                    ? "bg-cyan-500 text-black"
                    : "bg-transparent text-cyan-100 hover:bg-cyan-900/40"
                }`}
              >
                Workspace
              </button>
              <button
                type="button"
                onClick={() => setChartView("chart")}
                aria-pressed={chartView === "chart"}
                className={`px-3 text-[11px] font-bold uppercase tracking-wider transition ${
                  chartView === "chart"
                    ? "bg-cyan-500 text-black"
                    : "bg-transparent text-cyan-100 hover:bg-cyan-900/40"
                }`}
              >
                Patient Chart
              </button>
            </div>
          ) : null
        }
      />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 p-4 md:px-6">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-3">
          <CriticalResultsBadge facility={facility} />
          {/* No tile published: no gap for it either. */}
          <CohortCountsStrip facilityName={facility} className="empty:hidden" />
        </div>
        {alerts.problem && (
          <div className="lg:col-span-3">
            <InlineError
              message={`${alerts.problem} They are read again every 30 seconds.`}
              onRetry={alerts.retry}
            />
          </div>
        )}
        {/* Patient list */}
        <aside className="min-w-0 lg:col-span-1">
          <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <SectionHeader
              title="Active Census"
              subtitle={`${facility}`}
              right={<span className="text-[11px] font-semibold tabular-nums">{censusCount}</span>}
            />
            <div className="max-h-[calc(100vh-160px)] overflow-y-auto divide-y divide-slate-200">
              {loading && (
                <div className="p-4">
                  <TableSkeleton rows={4} columns={3} />
                </div>
              )}
              {error && (
                <div className="p-3">
                  <InlineError
                    message={
                      filteredPatients.length > 0
                        ? `${error} The patients below may be out of date.`
                        : error
                    }
                    onRetry={() => {
                      if (filteredPatients.length === 0) {
                        setLoading(true);
                        setError(null);
                      }
                      reload.current();
                    }}
                  />
                </div>
              )}
              {!loading && filteredPatients.length === 0 && !error && (
                <EmptyState
                  className="border-0 py-8"
                  description={`No patients are currently admitted to ${facility}. Patients appear here as soon as they are admitted.`}
                />
              )}
              {filteredPatients.map((p) => {
                const active = p.mrn === selectedMrn;
                const reading = lastVitals(p, vitalsNow);
                const held = safetyMrns.has(p.mrn);
                return (
                  <div key={p.mrn} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMrn(p.mrn);
                        setActionsMrn(p.mrn);
                      }}
                      aria-pressed={active}
                      className={`w-full text-left px-4 py-2.5 transition cursor-pointer focus-visible:-outline-offset-2! ${
                        active ? "bg-navy text-white hover:bg-navy/95" : "hover:bg-slate-100"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-medium truncate">
                          {p.first_name} {p.last_name}
                        </div>
                        <span
                          className={`shrink-0 text-[11px] font-mono px-1.5 py-0.5 rounded ${
                            active ? "bg-white/15 text-white" : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {p.room ?? "—"}
                        </span>
                      </div>
                      <div
                        className={`mt-0.5 text-xs truncate ${
                          active ? "text-white/75" : "text-slate-500"
                        }`}
                      >
                        {p.diagnosis || presentingComplaint(p.chief_complaint) || "—"}
                      </div>
                      <div
                        className={`mt-1 flex flex-wrap items-center gap-x-2.5 text-xs ${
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
                        {reading && <span>at {formatTime(reading.at)}</span>}
                      </div>
                      <div
                        className={`mt-1.5 flex flex-wrap items-center gap-1 ${held ? "pr-8" : ""}`}
                      >
                        <ClinicalAlerts
                          alerts={alertsFor(boardPatient(p))}
                          safetyAlert={held}
                          complete={alerts.complete && !!reading}
                        />
                      </div>
                    </button>
                    {/* On top of the row, not in it: a button must not contain a button. */}
                    {held && (
                      <InfoHint
                        className="absolute! bottom-2 right-4"
                        text="An active row in clinical_safety_alerts with status = Pending Review. Blocks new medication orders for this patient until an admin resolves it in System Admin → Medical Dictionary → Safety Alerts, or until the simulation decides it by itself after 45 seconds, signed Auto (simulation). Not a vitals-threshold indicator."
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </aside>

        {/* CPOE workspace */}
        <section className="min-w-0 lg:col-span-2 space-y-4">
          {!selected ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center text-sm text-slate-500">
              Select a patient from the census to open the CPOE workspace.
            </div>
          ) : chartView === "chart" ? (
            <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
              <SectionHeader
                tone="teal"
                title={`Patient Chart — ${selected.first_name ?? ""} ${selected.last_name ?? ""}`}
                subtitle={`${selected.mrn} · Rm ${selected.room ?? "—"} · ${selected.diagnosis || presentingComplaint(selected.chief_complaint) || "—"}`}
                right={
                  <a
                    href={`/patient/${selected.mrn}`}
                    target="_blank"
                    rel="noopener"
                    className="shrink-0 whitespace-nowrap text-[11px] font-semibold hover:underline"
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
              <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
                  <div className="flex items-center gap-3 max-sm:w-full">
                    <div className="grid place-items-center h-10 w-10 rounded-md bg-navy text-white">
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
                    value={codeStatus(selected.code_status).text}
                    accent={codeStatus(selected.code_status).alert ? "amber" : "default"}
                  />
                </div>
                <div className="mt-3 flex flex-wrap items-start gap-x-6 gap-y-3 border-t border-slate-200 pt-3">
                  <BannerStat
                    label="Chief Complaint"
                    value={presentingComplaint(selected.chief_complaint) || "Not recorded"}
                    wide
                  />
                  <BannerStat label="Diagnosis" value={selected.diagnosis || "Not recorded"} wide />
                  <AllergiesStat patient={selected} />
                  <button
                    type="button"
                    {...gate("btn_refer_patient", () => setTransferOpen(true))}
                    className="ml-auto inline-flex h-9 shrink-0 items-center justify-center gap-2 self-end whitespace-nowrap rounded-md bg-navy px-3 text-sm max-sm:w-full font-semibold text-white shadow-sm hover:bg-navy/90 transition disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <ArrowRightLeft className="h-4 w-4" />
                    Refer / Transfer Patient
                  </button>
                </div>
              </div>

              {/* CPOE form */}
              <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
                <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-200 px-4 py-2">
                  <div className="flex items-center gap-2">
                    <ClipboardList className="h-4 w-4 shrink-0 text-navy-ink" />
                    <h2 className="text-sm font-semibold text-slate-900">CPOE: Write New Orders</h2>
                  </div>
                  <span className="text-[11px] text-slate-500">
                    Pharmacist verifies medications
                  </span>
                </div>
                <div className="px-4 py-3">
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
              <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
                <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-200 px-4 py-2">
                  <div className="flex items-center gap-2">
                    <Brain className="h-4 w-4 shrink-0 text-violet-600" />
                    <h2 className="text-sm font-semibold text-slate-900">
                      Rule-Based Differential Suggestions
                    </h2>
                  </div>
                  <button
                    onClick={runDdx}
                    disabled={ddxLoading}
                    className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-violet-200 bg-violet-50 px-3 text-xs font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-60"
                  >
                    {ddxLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Stethoscope className="h-3.5 w-3.5" />
                    )}
                    {ddxLoading ? "Looking up…" : "Suggest Differentials"}
                  </button>
                </div>
                <div className="px-4 py-3">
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
                    <ol className="space-y-2">
                      {ddx.map((d, i) => (
                        <li
                          key={i}
                          className="rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="text-sm font-semibold text-slate-900">
                              {i + 1}. {d.dx}
                            </div>
                            <span className="shrink-0 whitespace-nowrap rounded-md border border-violet-200 bg-violet-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-violet-700">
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
            <DialogTitle className="text-base leading-snug">
              Inter-Facility Referral / Transfer
            </DialogTitle>
            <DialogDescription>
              Route this patient to another facility in the S.P.E.H.R. network or an outside
              provider for continued care.
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <div className="space-y-4">
              <div className="rounded-md bg-slate-50 border border-slate-200 px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                  Patient
                </div>
                <div className="text-sm font-semibold text-slate-900">
                  {selected.first_name} {selected.last_name}
                </div>
                <div className="mt-0.5 text-xs text-slate-500">
                  <span className="font-mono">{selected.mrn}</span> · Source: {md.facility}
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="transfer-destination">Destination Facility</Label>
                <select
                  id="transfer-destination"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                  className="h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-ink/30"
                >
                  {TRANSFER_DESTINATIONS.map((d) => (
                    <option key={d} value={d} disabled={d === md.facility}>
                      {d}
                      {d === md.facility ? " (current)" : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="transfer-reason">Clinical Reason for Referral</Label>
                <Textarea
                  id="transfer-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Requires Level I trauma services unavailable at current facility…"
                  rows={4}
                />
              </div>
              <div className="text-xs text-slate-500">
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
              className="bg-navy hover:bg-navy/90 text-white"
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
            const reading = lastVitals(p, vitalsNow);
            const fullName = [p.first_name, p.last_name].filter(Boolean).join(" ") || p.mrn;
            return (
              <>
                <DialogHeader>
                  <DialogTitle className="text-base leading-snug">
                    Clinical Actions: {fullName}
                  </DialogTitle>
                  <DialogDescription>
                    {actionsView === "note"
                      ? "Write a progress note and sign it with your PIN."
                      : actionsView === "discharge"
                        ? "Confirm every check, then discharge the patient."
                        : "Select a clinical action to perform for this patient."}
                  </DialogDescription>
                </DialogHeader>

                {/* Context Header */}
                <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3">
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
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
                    <div className="max-sm:col-span-2">
                      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                        Chief Complaint
                      </div>
                      <div className="text-slate-900">
                        {presentingComplaint(p.chief_complaint) || "Not recorded"}
                      </div>
                    </div>
                    <div className="max-sm:col-span-2">
                      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                        Diagnosis
                      </div>
                      <div className="text-slate-900">{p.diagnosis || "Not recorded"}</div>
                    </div>
                    <div className="col-span-2">
                      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                        Allergies
                      </div>
                      <AllergiesLine patient={p} />
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-200 pt-3">
                    <VitalChip label="HR" value={<VitalSign reading={reading} vital="hr" />} />
                    <VitalChip label="BP" value={<VitalSign reading={reading} vital="bp" />} />
                    <VitalChip label="SpO₂" value={<VitalSign reading={reading} vital="spo2" />} />
                  </div>
                  {reading && (
                    <p className="mt-2 text-[11px] text-slate-500">
                      Vital signs at {formatTime(reading.at)}
                    </p>
                  )}
                </div>

                {/* Rule-based text from the clinical scenario library, not a signed note */}
                <div className="rounded-md border border-purple-300 bg-purple-50/70 p-3">
                  <div className="mb-1.5">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-purple-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                      <Brain className="h-3 w-3" /> Consult Note · Decision support, unsigned
                    </span>
                  </div>
                  <p className="text-[max(0.75rem,11px)] leading-relaxed text-purple-950 whitespace-pre-wrap">
                    {differentialNote(p)}
                  </p>
                </div>

                {/* Action Buttons */}
                {actionsView === "menu" && (
                  <>
                    {/* Five actions fill two rows: three and two, or on a phone two, two and one. */}
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-6 [&>button:last-child]:col-span-2 sm:[&>button:nth-child(-n+3)]:col-span-2 sm:[&>button:nth-child(n+4)]:col-span-3">
                      <button
                        type="button"
                        {...gate("btn_create_med_order", () => {
                          setActionsMrn(null);
                          setOrderingFor(p);
                        })}
                        className="flex flex-col items-center justify-center gap-1 rounded-md bg-navy px-3 py-3 text-[max(0.8125rem,11px)] font-semibold text-white shadow-sm hover:bg-navy/90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="text-lg leading-6" aria-hidden>
                          💊
                        </span>
                        <span className="text-center leading-tight">Order Medication</span>
                      </button>
                      <button
                        type="button"
                        {...gate("btn_order_labs", () => {
                          setActionsMrn(null);
                          setOrderingFor(p);
                        })}
                        className="flex flex-col items-center justify-center gap-1 rounded-md bg-navy px-3 py-3 text-[max(0.8125rem,11px)] font-semibold text-white shadow-sm hover:bg-navy/90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="text-lg leading-6" aria-hidden>
                          🧪
                        </span>
                        <span className="text-center leading-tight">
                          Order Laboratory Evaluation
                        </span>
                      </button>
                      <button
                        type="button"
                        {...gate("btn_esign_note", () => setActionsView("note"))}
                        className="flex flex-col items-center justify-center gap-1 rounded-md bg-navy px-3 py-3 text-[max(0.8125rem,11px)] font-semibold text-white shadow-sm hover:bg-navy/90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="text-lg leading-6" aria-hidden>
                          ✍️
                        </span>
                        <span className="text-center leading-tight">
                          Write & E-Sign Progress Note
                        </span>
                      </button>
                      <button
                        type="button"
                        {...gate("btn_discharge_patient", () => setActionsView("discharge"))}
                        className="flex flex-col items-center justify-center gap-1 rounded-md bg-navy px-3 py-3 text-[max(0.8125rem,11px)] font-semibold text-white shadow-sm hover:bg-navy/90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <LogOut className="my-0.5 h-5 w-5" aria-hidden />
                        <span className="text-center leading-tight">Discharge Patient</span>
                      </button>
                      <button
                        type="button"
                        {...gate("btn_refer_patient", () => {
                          setSelectedMrn(p.mrn);
                          setActionsMrn(null);
                          setTransferOpen(true);
                        })}
                        className="flex flex-col items-center justify-center gap-1 rounded-md bg-navy px-3 py-3 text-[max(0.8125rem,11px)] font-semibold text-white shadow-sm hover:bg-navy/90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <ArrowRightLeft className="my-0.5 h-5 w-5" aria-hidden />
                        <span className="text-center leading-tight">Request Transfer</span>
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
                    <div className="grid gap-1.5">
                      <Label htmlFor="progress-note">Progress Note</Label>
                      <Textarea
                        id="progress-note"
                        value={noteText}
                        onChange={(e) => setNoteText(e.target.value)}
                        rows={5}
                        placeholder="Subjective, objective, assessment, plan…"
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="progress-note-pin">Master PIN (1234)</Label>
                      <Input
                        id="progress-note-pin"
                        type="password"
                        value={notePin}
                        onChange={(e) => setNotePin(e.target.value)}
                        placeholder="••••"
                      />
                    </div>
                    <DialogFooter>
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
                    <p className="text-sm text-slate-700">
                      Disposition: <span className="font-semibold">{DISPOSITION}</span>. This ends
                      the stay and frees the bed. To move the patient to another facility, go back
                      and choose Request Transfer.
                    </p>
                    <DischargeChecklist mrn={p.mrn} role="MD" onReady={setDischargeReady} />
                    <div className="grid gap-1.5">
                      <Label htmlFor="disposition-reason">Reason (required)</Label>
                      <Input
                        id="disposition-reason"
                        value={dischargeReason}
                        onChange={(e) => setDischargeReason(e.target.value)}
                        placeholder="For example: goals met, stable on oral treatment"
                      />
                    </div>
                    <DialogFooter>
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
                            await authorizeDischarge(mrn, `${DISPOSITION}: ${dischargeReason}`, {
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
                              description: `${fullName} · ${DISPOSITION}`,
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
                            Writing the discharge summary…
                          </>
                        ) : (
                          "Discharge to home"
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

function AllergiesStat({ patient }: { patient: Patient }) {
  const { state, text } = useAllergyStatus(patient);
  return (
    <BannerStat
      label="Allergies"
      value={text}
      accent={state === "none" ? "default" : "amber"}
      wide
    />
  );
}

function AllergiesLine({ patient }: { patient: Patient }) {
  const { state, text } = useAllergyStatus(patient);
  return (
    <div
      className={
        state === "recorded"
          ? "font-semibold text-critical"
          : state === "unknown"
            ? "font-semibold text-warning"
            : "text-slate-900"
      }
    >
      {text}
    </div>
  );
}

function VitalChip({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-md border border-slate-200 bg-white px-1 py-2 text-center sm:px-3">
      <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">{label}</div>
      <div className="whitespace-nowrap text-sm font-semibold text-slate-900">{value}</div>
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
