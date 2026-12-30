import {
  createFileRoute,
  Link,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { CdsProtocolModal } from "@/components/patient/CdsProtocolModal";
import { ChartSearch } from "@/components/patient/ChartSearch";
import ClinicalTriggersBanner from "@/components/patient/ClinicalTriggersBanner";
import DischargeConformanceBanner from "@/components/patient/DischargeConformanceBanner";
import { OrdersDialog } from "@/components/patient/OrdersDialog";
import { listName } from "@/lib/patient-name";
import { PatientBanner } from "@/components/patient/PatientBanner";
import SafetyAlertBanner from "@/components/patient/SafetyAlertBanner";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { supabase } from "@/integrations/supabase/client";
import { cdsButtonLabel } from "@/lib/care-gaps";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { titleHead } from "@/lib/page-title";
import { ChartProvider, useChart, type ChartActions } from "@/components/chart/chart-context";
import { ChartTabBar, SectionLinks } from "@/components/chart/ChartTabBar";
import { ChartTabContent } from "@/components/chart/ChartTabContent";
import { ChartToolbar } from "@/components/chart/ChartToolbar";
import { DischargeDialog } from "@/components/chart/DischargeDialog";
import { pendingStore } from "@/components/chart/pending-store";
import { PatientColumn } from "@/components/chart/PatientColumn";
import { PrintSummary } from "@/components/chart/PrintSummary";
import { ShortcutHelp, useChartShortcuts } from "@/components/chart/ShortcutHelp";
import { SignDialog } from "@/components/chart/SignDialog";
import { placeFromHash, SEARCH_PLACE } from "@/components/chart/tabs";
import type { PatientRecord } from "@/components/chart/types";
import { WorkloadDialog } from "@/components/chart/WorkloadDialog";

export const Route = createFileRoute("/patient/$mrn")({
  head: titleHead("Patient Chart"),
  component: PatientChart,
});

/** Paper is light whatever the screen theme: the tokens the chart uses, set to their light values for printing. */
const PAPER =
  "print:bg-white print:text-black print:[--background:#fff] print:[--card:#fff] print:[--foreground:#0f172a] print:[--card-foreground:#0f172a] print:[--muted:#f1f5f9] print:[--muted-foreground:#475569] print:[--border:#cbd5e1] print:[--primary:#0f172a] print:[--critical:#b91c1c] print:[--critical-soft:#fee2e2] print:[--warning:#92400e] print:[--warning-soft:#fef3c7] print:[--info-soft:#e0f2fe] print:[--success:#166534] print:[--success-soft:#dcfce7]";

/** Loads the patient; the chart itself is ChartScreen. */
function PatientChart() {
  const { mrn } = useParams({ from: "/patient/$mrn" });
  const [patient, setPatient] = useState<PatientRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      const { data, error } = await supabase
        .from("patients")
        .select(
          "id, mrn, first_name, last_name, age, dob, gender, room, code_status, chief_complaint, diagnosis, hr, bp_systolic, bp_diastolic, spo2, rr, temp, snomed_codes, icd10_codes, admission_time, facility_name, assigned_department, allergies, environmental_allergies, past_medical_history, past_surgical_history, family_history, current_medications, admission_source, status, discharge_time, discharge_summary, insurance_provider, insurance_policy_number, guarantor, primary_care_physician, emergency_contact_name, emergency_contact_relationship, emergency_contact_phone",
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
      <div className="min-h-screen grid place-items-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error || !patient) {
    return (
      <div className="min-h-screen grid place-items-center bg-background p-6">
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

  // Reading the patient again remounts the chart, so every section reloads too.
  return <ChartScreen patient={patient} onRefresh={() => setReloadKey((k) => k + 1)} />;
}

/** Laboratory and medication orders of this patient still being worked on. */
function useWorkloadCount(patient: PatientRecord): number {
  const [workloadCount, setWorkloadCount] = useState(0);
  useEffect(() => {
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
  }, [patient.mrn]);

  return workloadCount;
}

function ChartScreen({ patient, onRefresh }: { patient: PatientRecord; onRefresh: () => void }) {
  const navigate = useNavigate();
  const hash = useRouterState({ select: (s) => s.location.hash });
  const { tab, section } = placeFromHash(hash);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [dischargeOpen, setDischargeOpen] = useState(false);
  const [workloadOpen, setWorkloadOpen] = useState(false);
  const [signOpen, setSignOpen] = useState(false);
  const [protocolOpen, setProtocolOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  /** Counts requests to go somewhere, so choosing the section already open scrolls to it again. */
  const [visit, setVisit] = useState(0);
  const automationEnabled = useAutomationEnabled();
  const workloadCount = useWorkloadCount(patient);

  const goTo = useCallback(
    (anchor: string) => {
      setPrinting(false);
      setVisit((v) => v + 1);
      void navigate({
        to: ".",
        hash: anchor,
        // Back leaves the chart, as before; it does not step through the tabs.
        replace: true,
        resetScroll: false,
        hashScrollIntoView: false,
      });
    },
    [navigate],
  );
  useChartShortcuts((a) => (a.type === "help" ? setHelpOpen(true) : goTo(a.tab)));

  const actions = useMemo<ChartActions>(
    () => ({
      goTo,
      openOrders: () => setOrdersOpen(true),
      openDischarge: () => setDischargeOpen(true),
      openProtocol: () => setProtocolOpen(true),
    }),
    [goTo],
  );

  const orderPatient = {
    id: patient.id,
    mrn: patient.mrn,
    name: `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || "Unknown",
    facility: patient.facility_name ?? "Memorial Hospital",
    indication: patient.diagnosis || patient.chief_complaint || null,
  };

  return (
    <main
      className={`scroll-mt-[var(--sim-strip-h)] flex min-h-screen items-start bg-background print:block text-foreground [--chart-line-2:#0d9488] [--chart-line:#2f6fdb] dark:[--chart-line-2:#14a89a] dark:[--chart-line:#4f8ae8] ${PAPER}`}
    >
      <ChartProvider patient={patient} actions={actions}>
        <PatientColumn />
        <div className="min-w-0 flex-1">
          {/* Pinned together: who this chart belongs to, its tabs and its actions. */}
          <header className="sticky top-[var(--sim-strip-h)] z-30">
            <PatientBanner
              name={listName(patient)}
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
            <div className="flex flex-col-reverse border-b border-line-strong bg-surface md:flex-row">
              <ChartTabBar active={tab} onOpen={goTo} />
              <ChartToolbar
                workloadCount={workloadCount}
                automationEnabled={automationEnabled}
                goTo={goTo}
                onOrders={actions.openOrders}
                onDischarge={actions.openDischarge}
                onSign={() =>
                  pendingStore.get().length === 0
                    ? toast.info("No unsigned changes. Make an edit and choose Save draft first")
                    : setSignOpen(true)
                }
                onWorkload={() => setWorkloadOpen(true)}
                onRefresh={onRefresh}
                onPrintSummary={() => {
                  setPrinting(true);
                  window.scrollTo({ top: 0 });
                }}
                onHelp={() => setHelpOpen(true)}
              />
            </div>
          </header>
          <Protocol
            open={protocolOpen}
            patient={orderPatient}
            onClose={() => setProtocolOpen(false)}
          />
          {printing ? (
            <div className="px-2 py-3 md:px-4 print:p-0">
              <PrintSummary onClose={() => setPrinting(false)} />
            </div>
          ) : (
            <>
              <DischargeConformanceBanner mrn={patient.mrn} />
              <SafetyAlertBanner mrn={patient.mrn} />
              <ClinicalTriggersBanner mrn={patient.mrn} />
              <div className="space-y-2 px-2 pb-8 pt-2 md:px-3">
                <div className="flex flex-wrap items-center gap-2 print:hidden">
                  <div className="min-w-0 flex-1 basis-64 md:max-w-md lg:hidden">
                    <ChartSearch
                      mrn={patient.mrn}
                      patient={patient}
                      onOpen={(t) => goTo(SEARCH_PLACE[t])}
                    />
                  </div>
                  <ProtocolButton />
                </div>
                <SectionLinks tab={tab} onOpen={goTo} />
                <ChartTabContent tab={tab} section={section} visit={visit} />
              </div>
            </>
          )}
        </div>
      </ChartProvider>

      {ordersOpen && (
        <OrdersDialog
          patient={orderPatient}
          automationEnabled={automationEnabled}
          onClose={() => setOrdersOpen(false)}
        />
      )}
      {workloadOpen && <WorkloadDialog patient={patient} onClose={() => setWorkloadOpen(false)} />}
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
      {signOpen && <SignDialog onClose={() => setSignOpen(false)} />}
      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
    </main>
  );
}

/** Opens the newest order set the decision support suggests for this patient; nothing when there is none. */
function ProtocolButton() {
  const { cds, openProtocol } = useChart();
  const suggestion = cds.rows?.[0];
  if (!suggestion) return null;
  return (
    <button
      type="button"
      onClick={openProtocol}
      className="h-8 rounded-md border border-critical-line bg-critical-soft px-3 text-sm font-semibold text-foreground"
    >
      {cdsButtonLabel(suggestion.label)}
    </button>
  );
}

function Protocol({
  open,
  patient,
  onClose,
}: {
  open: boolean;
  patient: React.ComponentProps<typeof CdsProtocolModal>["patient"];
  onClose: () => void;
}) {
  const { cds } = useChart();
  const suggestion = cds.rows?.[0];
  if (!open || !suggestion) return null;
  return (
    <CdsProtocolModal
      key={suggestion.id}
      suggestion={suggestion}
      patient={patient}
      onDismissed={() => {
        onClose();
        cds.reload();
      }}
      onClose={onClose}
    />
  );
}
