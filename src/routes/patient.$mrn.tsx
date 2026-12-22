import {
  AlertTriangle,
  ArrowLeft,
  ClipboardList,
  FileText,
  FlaskConical,
  Home,
  Loader2,
  LogOut,
  PenLine,
  Pill,
  Power,
  Printer,
  RefreshCw,
  Scan,
  Settings,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ModalDialog } from "@/components/common/ModalDialog";
import { CdsProtocolModal } from "@/components/patient/CdsProtocolModal";
import { ChartSearch } from "@/components/patient/ChartSearch";
import ClinicalTriggersBanner from "@/components/patient/ClinicalTriggersBanner";
import DischargeConformanceBanner from "@/components/patient/DischargeConformanceBanner";
import { OrdersDialog } from "@/components/patient/OrdersDialog";
import { PatientBanner } from "@/components/patient/PatientBanner";
import SafetyAlertBanner from "@/components/patient/SafetyAlertBanner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { supabase } from "@/integrations/supabase/client";
import { allergyList, allergySummary } from "@/lib/allergies";
import { cdsButtonLabel } from "@/lib/care-gaps";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { titleHead } from "@/lib/page-title";
import { Link, createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { ActivityView } from "@/components/chart/ActivityView";
import { AdministrativeView } from "@/components/chart/AdministrativeView";
import { CurrentVitals, LiveTelemetry } from "@/components/chart/CurrentVitals";
import { DischargeDialog } from "@/components/chart/DischargeDialog";
import { FlowsheetsView } from "@/components/chart/FlowsheetsView";
import { HealthMgmtView } from "@/components/chart/HealthMgmtView";
import { HistoryProblemsView } from "@/components/chart/HistoryProblemsView";
import { LabsView } from "@/components/chart/LabsView";
import { MarView } from "@/components/chart/MarView";
import { NotesView } from "@/components/chart/NotesView";
import { NurseView } from "@/components/chart/NurseView";
import { OtherClinicalView } from "@/components/chart/OtherClinicalView";
import { RadiologyView } from "@/components/chart/RadiologyView";
import { SidebarProblems } from "@/components/chart/SidebarProblems";
import { SummaryView } from "@/components/chart/SummaryView";
import { TabRow } from "@/components/chart/TabRow";
import { ToolbarBtn } from "@/components/chart/ToolbarBtn";
import { WidgetHeader } from "@/components/chart/WidgetHeader";
import { WorkloadDialog } from "@/components/chart/WorkloadDialog";
import { useCdsActiveSuggestion } from "@/components/chart/chart-data";
import { pendingStore, usePendingChanges } from "@/components/chart/pending-store";
import { widgetBox } from "@/components/chart/styles";
import { ALL_TABS, TABS_ROW1, TABS_ROW2, TABS_ROW3, type TabKey } from "@/components/chart/tabs";
import type { PatientRecord } from "@/components/chart/types";

export const Route = createFileRoute("/patient/$mrn")({
  head: titleHead("Patient Chart"),
  component: PatientChart,
});

function PatientChart() {
  const { mrn } = useParams({ from: "/patient/$mrn" });
  const navigate = useNavigate();
  const [patient, setPatient] = useState<PatientRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey | null>("summary");
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [dischargeOpen, setDischargeOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [workloadCount, setWorkloadCount] = useState<number>(0);
  const [workloadOpen, setWorkloadOpen] = useState(false);
  const automationEnabled = useAutomationEnabled();
  const pending = usePendingChanges();
  const [signOpen, setSignOpen] = useState(false);
  const [signPin, setSignPin] = useState("");
  const [signError, setSignError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const [cdsPanelOpen, setCdsPanelOpen] = useState(false);
  const { suggestion: cdsSuggestion, refresh: refreshCds } = useCdsActiveSuggestion(mrn);

  const openSign = () => {
    if (pending.length === 0) {
      toast.info("No unsigned changes — make an edit and click Save first");
      return;
    }
    setSignPin("");
    setSignError(null);
    setSignOpen(true);
  };

  const verifyAndCommitAll = async () => {
    if (signPin !== "1234") {
      setSignError("Invalid Signature PIN.");
      return;
    }
    setSigning(true);
    const items = pendingStore.get();
    let ok = 0;
    for (const it of items) {
      try {
        await it.commit();
        pendingStore.remove(it.id);
        ok++;
      } catch (e: any) {
        toast.error(`Failed to sign "${it.label}": ${e?.message ?? "error"}`);
      }
    }
    setSigning(false);
    setSignOpen(false);
    if (ok > 0) toast.success(`Signed & saved ${ok} change${ok === 1 ? "" : "s"}`);
  };

  // Live workload badge — pending labs+meds for this patient
  useEffect(() => {
    if (!patient) return;
    let cancelled = false;
    const refresh = async () => {
      const [labs, meds] = await Promise.all([
        supabase
          .from("lab_orders")
          .select("id", { count: "exact", head: true })
          .eq("patient_mrn", patient.mrn)
          .in("status", ["Ordered", "Processing", "ORDERED", "PROCESSING"]),
        supabase
          .from("medication_orders")
          .select("id", { count: "exact", head: true })
          .eq("patient_mrn", patient.mrn)
          .in("status", [
            "Ordered",
            "Pending Verification",
            "Dispensed",
            "ORDERED",
            "PENDING_VERIFICATION",
            "DISPENSED",
          ]),
      ]);
      if (cancelled) return;
      setWorkloadCount((labs.count ?? 0) + (meds.count ?? 0));
    };
    refresh();
    const ch = supabase
      .channel(`patient-workload-${patient.mrn}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "lab_orders",
          filter: `patient_mrn=eq.${patient.mrn}`,
        },
        refresh,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "medication_orders",
          filter: `patient_mrn=eq.${patient.mrn}`,
        },
        refresh,
      )
      .subscribe();
    return () => {
      cancelled = true;
      supabase.removeChannel(ch);
    };
  }, [patient?.mrn]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      const { data, error } = await supabase
        .from("patients")
        .select(
          "id, mrn, first_name, last_name, age, dob, gender, room, code_status, chief_complaint, diagnosis, hr, bp_systolic, bp_diastolic, spo2, rr, temp, snomed_codes, icd10_codes, admission_time, facility_name, assigned_department, allergies, environmental_allergies, past_medical_history, past_surgical_history, family_history, current_medications, admission_source",
        )
        .eq("mrn", mrn)
        .maybeSingle();
      if (cancelled) return;
      if (error) setError(error.message);
      else setPatient(data as PatientRecord | null);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [mrn, reloadKey]);

  if (loading) {
    return (
      <div className="min-h-screen grid place-items-center bg-slate-50">
        <Loader2 className="h-5 w-5 animate-spin text-slate-500" />
      </div>
    );
  }

  if (error || !patient) {
    return (
      <div className="min-h-screen grid place-items-center bg-slate-50 p-6">
        <div className="text-center max-w-sm">
          <AlertTriangle className="h-6 w-6 text-critical mx-auto mb-2" />
          <h1 className="text-lg font-semibold">Chart not found</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {error ?? `No patient with MRN ${mrn}.`}
          </p>
          <Link
            to="/nursing-board"
            className="inline-flex items-center gap-1 mt-4 text-sm text-[var(--teal)] hover:underline"
          >
            <ArrowLeft className="h-4 w-4" /> Back to Floor Board
          </Link>
        </div>
      </div>
    );
  }

  const orderPatient = {
    id: patient.id,
    mrn: patient.mrn,
    name: `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || "Unknown",
    facility: patient.facility_name ?? "Memorial Hospital",
    indication: patient.diagnosis || patient.chief_complaint || null,
  };
  const fullName =
    `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || "Unknown Patient";
  const codeStatus = (patient.code_status ?? "").trim() || "Full Code";
  const allergies = allergyList(patient);

  const handleSuspend = async () => {
    if (!confirm("Suspend session and sign out?")) return;
    await supabase.auth.signOut().catch(() => {});
    toast.success("Session suspended");
    navigate({ to: "/" }).catch(() => {});
  };

  const refreshChart = () => {
    // Reading the patient again remounts every section, so each one reloads too.
    setReloadKey((k) => k + 1);
  };

  const handlePrint = () => window.print();

  const openTab = (key: TabKey) => {
    setTab(key);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <main className="min-h-screen bg-[#e9e7e0]">
      {/* Pinned together: the toolbar, and under it who this chart belongs to. */}
      <header className="sticky top-[var(--sim-strip-h)] z-30">
        <div className="on-dark flex items-stretch bg-[#2c2c2c] text-white print:hidden">
          <Link
            to="/nursing-board"
            className="flex flex-col items-center justify-center px-2 py-1.5 border-r border-white/10 hover:bg-white/10 transition min-w-[56px] xl:min-w-[64px]"
          >
            <ArrowLeft className="h-4 w-4 text-emerald-400 mb-0.5" />
            <span className="text-[10px] tracking-wide">Return To</span>
          </Link>
          <ToolbarBtn
            wideOnly
            label="Home"
            icon={<Home className="h-4 w-4" />}
            onClick={() => navigate({ to: "/" }).catch(() => {})}
          />
          <ToolbarBtn
            wideOnly
            label="Trackers"
            icon={<ClipboardList className="h-4 w-4" />}
            onClick={() => navigate({ to: "/nursing-board" }).catch(() => {})}
          />
          <ToolbarBtn
            label="Chart"
            icon={<FileText className="h-4 w-4" />}
            active
            onClick={() => {
              setTab("summary");
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          />
          <ToolbarBtn
            label="Document"
            icon={<PenLine className="h-4 w-4" />}
            onClick={() => {
              setTab("providernotes");
              toast.info("Opened Provider Notes — add or sign a note");
            }}
          />
          <ToolbarBtn
            label="Orders"
            icon={<FlaskConical className="h-4 w-4" />}
            onClick={() => setOrdersOpen(true)}
          />
          <ToolbarBtn
            wideOnly
            label="Discharge"
            icon={<LogOut className="h-4 w-4" />}
            onClick={() => setDischargeOpen(true)}
          />
          <div className="hidden flex-1 md:block" />
          <ToolbarBtn
            side="right"
            label="Sign"
            icon={<PenLine className="h-4 w-4" />}
            badge={pending.length}
            onClick={openSign}
          />
          <ToolbarBtn
            side="right"
            label="Workload"
            icon={<ClipboardList className="h-4 w-4" />}
            badge={workloadCount}
            onClick={() => setWorkloadOpen(true)}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <ToolbarBtn side="right" label="Menu" icon={<Settings className="h-4 w-4" />} />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-60 overflow-y-auto"
            >
              <DropdownMenuItem onSelect={refreshChart}>
                <RefreshCw className="h-3.5 w-3.5" /> Refresh chart
              </DropdownMenuItem>
              {/* after the menu has closed, so it is not on the printed page */}
              <DropdownMenuItem onSelect={() => setTimeout(handlePrint, 150)}>
                <Printer className="h-3.5 w-3.5" /> Print this section
              </DropdownMenuItem>
              <DropdownMenuItem
                className="md:hidden"
                onSelect={() => navigate({ to: "/nursing-board" }).catch(() => {})}
              >
                <ClipboardList className="h-3.5 w-3.5" /> Trackers
              </DropdownMenuItem>
              <DropdownMenuItem
                className="md:hidden"
                onSelect={() => navigate({ to: "/" }).catch(() => {})}
              >
                <Home className="h-3.5 w-3.5" /> Home
              </DropdownMenuItem>
              <DropdownMenuItem className="md:hidden" onSelect={() => setDischargeOpen(true)}>
                <LogOut className="h-3.5 w-3.5" /> Discharge patient
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => navigate({ to: "/physician-board" }).catch(() => {})}
              >
                <Users className="h-3.5 w-3.5" /> Physician workspace
              </DropdownMenuItem>
              <DropdownMenuItem className="md:hidden" onSelect={() => void handleSuspend()}>
                <Power className="h-3.5 w-3.5" /> Suspend session
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11px] text-slate-500">
                Jump to section
              </DropdownMenuLabel>
              {ALL_TABS.map((t) => (
                <DropdownMenuItem key={t.key} onSelect={() => openTab(t.key)}>
                  {t.label}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11px] font-normal text-slate-500">
                Automation: {automationEnabled ? "on" : "off"}
              </DropdownMenuLabel>
            </DropdownMenuContent>
          </DropdownMenu>
          <ToolbarBtn
            wideOnly
            side="right"
            label="Suspend"
            icon={<Power className="h-4 w-4 text-red-400" />}
            onClick={handleSuspend}
          />
        </div>
        <PatientBanner
          name={fullName}
          mrn={patient.mrn}
          age={patient.age}
          gender={patient.gender}
          dob={patient.dob}
          allergies={patient.allergies}
          environmentalAllergies={patient.environmental_allergies}
          codeStatus={patient.code_status}
          room={patient.room}
          department={patient.assigned_department}
          facility={patient.facility_name}
          complaint={presentingComplaint(patient.chief_complaint)}
        />
      </header>

      {ordersOpen && (
        <OrdersDialog
          patient={orderPatient}
          automationEnabled={automationEnabled}
          onClose={() => setOrdersOpen(false)}
        />
      )}
      {workloadOpen && <WorkloadDialog patient={patient} onClose={() => setWorkloadOpen(false)} />}
      <DischargeConformanceBanner mrn={patient.mrn} />
      <SafetyAlertBanner mrn={patient.mrn} />
      <ClinicalTriggersBanner mrn={patient.mrn} />
      {cdsPanelOpen && cdsSuggestion && (
        <CdsProtocolModal
          key={cdsSuggestion.id}
          suggestion={cdsSuggestion}
          patient={orderPatient}
          onDismissed={() => {
            setCdsPanelOpen(false);
            refreshCds();
          }}
          onClose={() => setCdsPanelOpen(false)}
        />
      )}
      {dischargeOpen && (
        <DischargeDialog
          patient={patient}
          onClose={() => setDischargeOpen(false)}
          onDone={() => {
            setDischargeOpen(false);
            navigate({ to: "/nursing-board" }).catch(() => {});
          }}
        />
      )}

      {signOpen && (
        <ModalDialog
          title="Digital Signature Verification"
          icon={<ShieldCheck className="h-4 w-4 text-[var(--navy,#0b2545)]" />}
          size="sm"
          onClose={() => setSignOpen(false)}
        >
          <div className="space-y-3">
            <p className="text-[12px] text-slate-600">
              Enter your 4-digit clinician PIN to permanently sign and save the following unsigned
              change{pending.length === 1 ? "" : "s"}:
            </p>
            <ul className="rounded border border-slate-200 bg-slate-50 divide-y divide-slate-200 text-[11.5px]">
              {pending.map((p) => (
                <li key={p.id} className="px-2.5 py-1.5 flex items-center gap-2">
                  <PenLine className="h-3 w-3 text-slate-400" />
                  <span className="truncate text-slate-700">{p.label}</span>
                </li>
              ))}
            </ul>
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={signPin}
              onChange={(e) => {
                setSignPin(e.target.value.replace(/\D/g, "").slice(0, 4));
                setSignError(null);
              }}
              onKeyDown={(e) => e.key === "Enter" && verifyAndCommitAll()}
              autoFocus
              placeholder="••••"
              className="w-full h-12 rounded border-2 border-slate-300 px-3 text-center font-mono text-2xl tracking-[0.6em] focus:outline-none focus:border-[var(--teal,#13b5b1)]"
            />
            {signError && (
              <p className="text-[11.5px] font-bold text-red-600 text-center">{signError}</p>
            )}
            <button
              onClick={verifyAndCommitAll}
              disabled={signing || signPin.length !== 4}
              className="w-full rounded bg-emerald-700 text-white px-3 h-9 text-[11px] font-bold uppercase tracking-wider hover:bg-emerald-800 disabled:opacity-50"
            >
              {signing ? "Signing…" : "Verify & Sign"}
            </button>
          </div>
        </ModalDialog>
      )}

      {/* Body — main content + right patient sidebar */}
      <div className="flex">
        {/* Main column */}
        <div className="flex-1 min-w-0 px-2 pt-3 pb-6">
          {/* Clinical tab rows */}
          <nav className="space-y-1.5 mb-3 print:hidden" aria-label="Chart sections">
            <ChartSearch mrn={patient.mrn} patient={patient} onOpen={openTab} />
            <label className="block md:hidden">
              <span className="sr-only">Chart section</span>
              <select
                value={tab ?? "summary"}
                onChange={(e) => openTab(e.target.value as TabKey)}
                className="h-10 w-full rounded-md border border-slate-400 bg-white px-2.5 text-sm font-semibold text-slate-900"
              >
                {ALL_TABS.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-center gap-1">
              <div className="hidden min-w-0 flex-1 md:block">
                <TabRow tabs={TABS_ROW1} active={tab} onClick={(k) => setTab(k)} variant="blue" />
              </div>
              {cdsSuggestion && (
                <button
                  onClick={() => setCdsPanelOpen(true)}
                  className="inline-flex w-full items-center justify-center gap-2 md:w-auto md:whitespace-nowrap"
                  style={{
                    background: "var(--critical-soft)",
                    border: "1px solid var(--critical)",
                    borderRadius: 6,
                    padding: "4px 12px",
                    color: "var(--critical)",
                    fontWeight: 600,
                  }}
                >
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-red-600" />
                  </span>
                  <span>{cdsButtonLabel(cdsSuggestion.label)}</span>
                </button>
              )}
            </div>
            <div className="hidden space-y-1.5 md:block">
              <TabRow tabs={TABS_ROW2} active={tab} onClick={(k) => setTab(k)} variant="blue" />
              <TabRow tabs={TABS_ROW3} active={tab} onClick={(k) => setTab(k)} variant="cream" />
            </div>
          </nav>

          {tab === "summary" ? (
            <SummaryView mrn={patient.mrn} patient={patient} />
          ) : tab === "diagnostics" ? (
            <div className="space-y-3">
              <div className={widgetBox + " overflow-x-auto"}>
                <WidgetHeader
                  title="Laboratory Results"
                  icon={<FlaskConical className="h-3.5 w-3.5" />}
                />
                <LabsView
                  mrn={patient.mrn}
                  complaint={patient.chief_complaint ?? null}
                  sex={patient.gender}
                />
              </div>
              <div className={widgetBox + " overflow-x-auto"}>
                <WidgetHeader title="Radiographs" icon={<Scan className="h-3.5 w-3.5" />} />
                <RadiologyView mrn={patient.mrn} />
              </div>
            </div>
          ) : tab === "medications" ? (
            <div className={widgetBox + " overflow-x-auto"}>
              <WidgetHeader
                title="Medication Administration Record"
                icon={<Pill className="h-3.5 w-3.5" />}
              />
              <MarView
                patientId={patient.id}
                mrn={patient.mrn}
                complaint={patient.chief_complaint ?? null}
              />
            </div>
          ) : tab === "providernotes" ? (
            <div className="space-y-3">
              <div className={widgetBox + " p-3"}>
                <NotesView mrn={patient.mrn} patient={patient} />
              </div>
            </div>
          ) : tab === "activity" ? (
            <ActivityView mrn={patient.mrn} patient={patient} />
          ) : tab === "flowsheets" ? (
            <FlowsheetsView patient={patient} />
          ) : tab === "nurse" ? (
            <NurseView patient={patient} />
          ) : tab === "history" ? (
            <HistoryProblemsView patient={patient} />
          ) : tab === "administrative" ? (
            <AdministrativeView patient={patient} />
          ) : tab === "otherclinical" ? (
            <OtherClinicalView patient={patient} />
          ) : tab === "healthmgmt" ? (
            <HealthMgmtView patient={patient} />
          ) : null}
        </div>

        {/* Right patient sidebar */}
        <aside className="hidden xl:block print:hidden w-[300px] shrink-0 bg-white border-l border-slate-300 min-h-[calc(100vh-50px)]">
          <div className="px-3 pt-2 pb-3 border-b border-slate-200">
            <h2 className="text-[13px] font-semibold text-slate-900 leading-tight">This visit</h2>
            <div className="text-[11px] text-slate-700 mt-1">
              REG ER, SA Main ED{" "}
              <span className="text-slate-500">Acute -{patient.room ?? "A11"}</span>
            </div>
            <div className="mt-2 flex gap-3 text-[11px]">
              <span className="text-slate-600">1.58m / 78kg</span>
              <span className="text-slate-600">BMI: 31.2 kg/m²</span>
            </div>
            <div className="mt-2 text-[13px] font-semibold text-orange-700">
              {presentingComplaint(patient.chief_complaint) || "—"}
            </div>
            <div className="mt-2 flex items-center justify-between">
              <div className="text-[10px] text-slate-500">
                <div>Acc#</div>
                <div className="font-mono text-slate-700">SE{patient.mrn.slice(-7)}</div>
              </div>
            </div>
          </div>

          {/* Live telemetry pulled into clinical sidebar */}
          <div className="px-3 py-2 border-b border-slate-200 bg-[#0b2545] text-white">
            <div className="text-[10px] uppercase tracking-widest text-white/55 mb-1">
              Live Telemetry
            </div>
            <LiveTelemetry patient={patient} />
          </div>

          <div className="px-3 py-2 border-b border-slate-200">
            <div className="text-[12px] font-semibold text-slate-800 mb-1">● Active Problems</div>
            <SidebarProblems patient={patient} />
          </div>

          <div className="px-3 py-2 border-b border-slate-200">
            <div className="text-[12px] font-semibold text-slate-800 mb-1">● Allergies</div>
            {allergies.length === 0 ? (
              <div className="text-[11.5px] text-slate-700">NKDA — no known allergies</div>
            ) : (
              <ul className="text-[11.5px] text-slate-700">
                {allergies.map((a) => (
                  <li key={a.name} className="flex justify-between gap-2">
                    <span className="font-semibold text-critical">{a.name}</span>
                    <span className="text-slate-500">{a.reaction ?? a.type}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="px-3 py-2">
            <div className="text-[12px] font-semibold text-slate-800 mb-1">● Vitals: Current</div>
            <CurrentVitals patient={patient} />
            <div className="mt-1 grid grid-cols-[60px_1fr] gap-y-1 text-[11.5px]">
              <span className="text-slate-600">Code</span>
              <span className="font-mono">{codeStatus}</span>
              <span className="text-slate-600">Allergy</span>
              <span className={allergies.length > 0 ? "text-critical font-bold" : "font-mono"}>
                {allergySummary(patient)}
              </span>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}
