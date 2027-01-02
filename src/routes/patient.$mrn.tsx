import {
  createFileRoute,
  Link,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AlertTriangle, ArrowLeft, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { CdsProtocolModal } from "@/components/patient/CdsProtocolModal";
import { ChartSearch } from "@/components/patient/ChartSearch";
import ClinicalTriggersBanner from "@/components/patient/ClinicalTriggersBanner";
import DischargeConformanceBanner from "@/components/patient/DischargeConformanceBanner";
import { OrdersDialog } from "@/components/patient/OrdersDialog";
import { PatientBanner } from "@/components/patient/PatientBanner";
import SafetyAlertBanner from "@/components/patient/SafetyAlertBanner";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { supabase } from "@/integrations/supabase/client";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { titleHead } from "@/lib/page-title";
import { readFailureReason } from "@/lib/read-error";
import { ChartProvider, useChart } from "@/components/chart/chart-context";
import { ChartSidebar } from "@/components/chart/ChartSidebar";
import { ChartTabBar } from "@/components/chart/ChartTabBar";
import { ChartTabContent } from "@/components/chart/ChartTabContent";
import { ChartToolbar } from "@/components/chart/ChartToolbar";
import { DischargeDialog } from "@/components/chart/DischargeDialog";
import { pendingStore } from "@/components/chart/pending-store";
import { PrintSummary } from "@/components/chart/PrintSummary";
import { SignDialog } from "@/components/chart/SignDialog";
import { tabFromHash, type ChartTab } from "@/components/chart/tabs";
import type { PatientRecord } from "@/components/chart/types";
import { WorkloadDialog } from "@/components/chart/WorkloadDialog";

export const Route = createFileRoute("/patient/$mrn")({
  head: titleHead("Patient Chart"),
  component: PatientChart,
});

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
      if (error) setError(readFailureReason(error));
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
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> Opening the chart…
        </div>
      </div>
    );
  }

  if (error || !patient) {
    return (
      <div className="min-h-screen grid place-items-center bg-slate-50 p-6">
        <div className="text-center max-w-sm">
          <AlertTriangle className="h-6 w-6 text-critical mx-auto mb-2" />
          <h1 className="text-lg font-semibold">
            {error ? "The chart could not be read" : "Chart not found"}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {error ?? `No patient with MRN ${mrn}.`}
          </p>
          {error && (
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="mr-4 mt-4 h-9 rounded-md border border-border bg-card px-4 text-[max(0.8125rem,11px)] font-semibold hover:bg-muted"
            >
              Retry
            </button>
          )}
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
  const tab = tabFromHash(useRouterState({ select: (s) => s.location.hash }));
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [dischargeOpen, setDischargeOpen] = useState(false);
  const [workloadOpen, setWorkloadOpen] = useState(false);
  const [signOpen, setSignOpen] = useState(false);
  const [protocolOpen, setProtocolOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const automationEnabled = useAutomationEnabled();
  const workloadCount = useWorkloadCount(patient);

  const goTo = (next: ChartTab) => {
    setPrinting(false);
    void navigate({
      to: ".",
      hash: next,
      // Back leaves the chart; it does not step through the tabs.
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
    });
    window.scrollTo({ top: 0 });
  };

  const orderPatient = {
    id: patient.id,
    mrn: patient.mrn,
    name: `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || "Unknown",
    facility: patient.facility_name ?? "Memorial Hospital",
    indication: patient.diagnosis || patient.chief_complaint || null,
  };
  const fullName =
    `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || "Unknown Patient";

  return (
    <main className="flex min-h-screen flex-col bg-[#e9e7e0] print:block print:min-h-0! print:bg-white">
      {/* Pinned together: the toolbar, and under it who this chart belongs to. */}
      <header className="sticky top-[var(--sim-strip-h)] z-30">
        <ChartToolbar
          workloadCount={workloadCount}
          automationEnabled={automationEnabled}
          goTo={goTo}
          onOrders={() => setOrdersOpen(true)}
          onDischarge={() => setDischargeOpen(true)}
          onSign={() =>
            pendingStore.get().length === 0
              ? toast.info("No unsigned changes — make an edit and click Save first")
              : setSignOpen(true)
          }
          onWorkload={() => setWorkloadOpen(true)}
          onRefresh={onRefresh}
          onPrintSummary={() => {
            setPrinting(true);
            window.scrollTo({ top: 0 });
          }}
        />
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

      <ChartProvider patient={patient} openProtocol={() => setProtocolOpen(true)}>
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
            <div className="space-y-2 p-2 empty:hidden">
              <DischargeConformanceBanner mrn={patient.mrn} />
              <SafetyAlertBanner mrn={patient.mrn} />
              <ClinicalTriggersBanner mrn={patient.mrn} />
            </div>
            <div className="flex flex-1 print:block">
              <div className="min-w-0 flex-1 px-2 pb-4 pt-2">
                <div className="mb-2 space-y-1.5 print:hidden">
                  <ChartSearch mrn={patient.mrn} patient={patient} onOpen={goTo} />
                  <ChartTabBar active={tab} onOpen={goTo} />
                </div>
                <div data-testid={`chart-tab-${tab}`}>
                  <ChartTabContent tab={tab} />
                </div>
              </div>
              <ChartSidebar />
            </div>
          </>
        )}
      </ChartProvider>
    </main>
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
