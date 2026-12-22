import { createFileRoute } from "@tanstack/react-router";
import { formatDateTime } from "@/lib/format";
import { attendingFor } from "@/lib/medical-staff";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Loader2, FlaskConical, Sparkles, CheckCircle2 } from "lucide-react";
import { BoardHeader } from "@/components/BoardShell";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { ModuleRibbon, SectionHeader } from "@/components/ClinicalShell";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { resultForSex, sexSpecificRange } from "@/lib/sex-specific-labs";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { fetchWithTimeout } from "@/lib/async-timeout";
import { InfoHint } from "@/components/ui/info-hint";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/common/StatusBadge";
import { EmptyState } from "@/components/common/EmptyState";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { severityRowVariants } from "@/components/common/SeverityRow";
import { labLoincFor } from "@/lib/lab-loinc-map";
import { mentionsHyperglycemicCrisis } from "@/lib/pathway-keywords";
import { titleHead } from "@/lib/page-title";

export const Route = createFileRoute("/lab-board")({
  head: titleHead("Laboratory"),
  component: LabBoard,
});

interface LabValue {
  test: string;
  value: string;
  unit: string;
  range: string;
  flag: "H" | "L" | "CRITICAL" | "NORMAL";
}

interface LabOrderRow {
  id: string;
  patient_mrn: string;
  patient_name: string;
  requested_by: string;
  facility_name: string;
  test_type: string;
  loinc_code?: string | null;
  loinc_display?: string | null;
  clinical_condition: string | null;
  status: string | null;
  results_data: LabValue[] | null;
  created_at: string | null;
  result_value?: string | null;
  collected_at?: string | null;
  resulted_at?: string | null;
}

interface BoardPatient {
  mrn: string;
  name: string;
  admission_time: string | null;
  gender: string | null;
}

interface FeedRow {
  key: string;
  timestamp: string | null;
  patient_name: string;
  patient_mrn: string;
  test_type: string;
  loinc: { code: string; display: string } | null;
  result_value: string | null;
  status: string;
  physician: string;
  hasCritical: boolean;
}

function generateMockResults(
  testType: string,
  condition: string | null,
  sex: string | null,
): LabValue[] {
  return mockResults(testType, condition).map((r) => {
    const range = sexSpecificRange({ name: r.test }, sex);
    if (!range) return r;
    const v = Number(r.value);
    return { ...r, range: range.ref, flag: v < range.lo ? "L" : v > range.hi ? "H" : "NORMAL" };
  });
}

function mockResults(testType: string, condition: string | null): LabValue[] {
  const dx = (condition || "").toLowerCase();
  const hasSepsis = dx.includes("sepsis") || dx.includes("septic");
  const hasDKA = mentionsHyperglycemicCrisis(dx);
  const hasCardiac =
    dx.includes("chf") ||
    dx.includes("heart failure") ||
    dx.includes("mi") ||
    dx.includes("myocardial") ||
    dx.includes("infarction");

  if (testType === "CBC Pack") {
    if (hasSepsis) {
      return [
        { test: "WBC", value: "18.5", unit: "k/uL", range: "4.5–11.0", flag: "CRITICAL" },
        { test: "Hgb", value: "11.8", unit: "g/dL", range: "12–17", flag: "L" },
        { test: "Platelets", value: "142", unit: "k/uL", range: "150–400", flag: "L" },
      ];
    }
    return [
      { test: "WBC", value: "7.2", unit: "k/uL", range: "4.5–11.0", flag: "NORMAL" },
      { test: "Hgb", value: "13.9", unit: "g/dL", range: "12–17", flag: "NORMAL" },
      { test: "Platelets", value: "245", unit: "k/uL", range: "150–400", flag: "NORMAL" },
    ];
  }

  if (testType === "Metabolic Panel CMP") {
    if (hasDKA) {
      return [
        { test: "Glucose", value: "450", unit: "mg/dL", range: "70–110", flag: "CRITICAL" },
        { test: "Potassium", value: "5.6", unit: "mEq/L", range: "3.5–5.0", flag: "H" },
        { test: "Bicarbonate", value: "12", unit: "mEq/L", range: "22–28", flag: "L" },
      ];
    }
    return [
      { test: "Glucose", value: "98", unit: "mg/dL", range: "70–110", flag: "NORMAL" },
      { test: "Potassium", value: "4.1", unit: "mEq/L", range: "3.5–5.0", flag: "NORMAL" },
      { test: "Bicarbonate", value: "24", unit: "mEq/L", range: "22–28", flag: "NORMAL" },
    ];
  }

  if (testType === "Arterial Blood Gas") {
    if (hasDKA) {
      return [
        { test: "pH", value: "7.15", unit: "", range: "7.35–7.45", flag: "CRITICAL" },
        { test: "pCO2", value: "22", unit: "mmHg", range: "35–45", flag: "L" },
        { test: "HCO3", value: "11", unit: "mEq/L", range: "22–26", flag: "L" },
      ];
    }
    return [
      { test: "pH", value: "7.40", unit: "", range: "7.35–7.45", flag: "NORMAL" },
      { test: "pCO2", value: "40", unit: "mmHg", range: "35–45", flag: "NORMAL" },
      { test: "HCO3", value: "24", unit: "mEq/L", range: "22–26", flag: "NORMAL" },
    ];
  }

  if (testType === "Cardiac Troponin") {
    if (hasCardiac) {
      return [
        { test: "Troponin I", value: "0.85", unit: "ng/mL", range: "<0.04", flag: "CRITICAL" },
      ];
    }
    return [{ test: "Troponin I", value: "0.02", unit: "ng/mL", range: "<0.04", flag: "NORMAL" }];
  }

  if (testType === "Serum Lactate") {
    if (hasSepsis) {
      return [
        { test: "Lactate", value: "4.2", unit: "mmol/L", range: "0.5–2.2", flag: "CRITICAL" },
      ];
    }
    return [{ test: "Lactate", value: "1.4", unit: "mmol/L", range: "0.5–2.2", flag: "NORMAL" }];
  }

  return [];
}

/** The LOINC code and name under a test, or a plain note when the test name has no code. */
function LoincLine({ loinc }: { loinc: { code: string; display: string } | null }) {
  return (
    <div className="mt-0.5 text-[10px] text-slate-500">
      {loinc ? (
        <>
          LOINC <span className="font-mono">{loinc.code}</span> · {loinc.display}
        </>
      ) : (
        "No LOINC code for this test name"
      )}
    </div>
  );
}

function LabBoard() {
  const { facility } = useFacility();
  const tech = useActiveStaff("Lab");
  // DB target_role for laboratory tech is "CLT"
  const { can, gate } = useRolePermissions("CLT");
  const automationEnabled = useAutomationEnabled();
  const [orders, setOrders] = useState<LabOrderRow[]>([]);
  const [completedOrders, setCompletedOrders] = useState<LabOrderRow[]>([]);
  const [boardPatients, setBoardPatients] = useState<BoardPatient[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<Record<string, LabValue[]>>({});
  const [processing, setProcessing] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<string | null>(null);
  // Real, uncapped counts for the KPI ribbon — exact head counts against
  // the full table, not the length of the capped 250/150-row feed arrays
  // below (those arrays are deliberately truncated for render performance
  // and would silently plateau the "Pending"/"Resulted" tiles once a
  // facility's queue outgrows the cap).
  const [pendingCount, setPendingCount] = useState(0);
  const [resultedCount, setResultedCount] = useState(0);
  const initialLoadRef = useRef(true);

  const load = async () => {
    if (initialLoadRef.current) setLoading(true);
    const [
      { data: labData },
      { data: completedData },
      { data: patientData },
      { count: pendingTotal },
      { count: resultedTotal },
    ] = await fetchWithTimeout(async () => {
      const [labRes, completedRes, patientRes, pendingCountRes, resultedCountRes] =
        await Promise.all([
          supabase
            .from("lab_orders")
            .select("*")
            .eq("facility_name", facility)
            .in("status", [
              "Ordered",
              "ORDERED",
              "Pending",
              "PENDING",
              "Pending Collection",
              "Processing",
              "PROCESSING",
              "Reported",
              "Resulted",
              "Completed",
            ])
            .order("created_at", { ascending: false })
            .limit(250),
          supabase
            .from("lab_orders")
            .select("*")
            .eq("facility_name", facility)
            .in("status", ["Reported", "Resulted", "Completed"])
            .order("resulted_at", { ascending: false, nullsFirst: false })
            .order("created_at", { ascending: false, nullsFirst: false })
            .limit(150),
          supabase
            .from("patients")
            .select("mrn, first_name, last_name, name, admission_time, gender")
            .eq("facility_name", facility)
            .eq("status", "Admitted")
            .order("admission_time", { ascending: false })
            .limit(25),
          supabase
            .from("lab_orders")
            .select("id", { count: "exact", head: true })
            .eq("facility_name", facility)
            .in("status", [
              "Ordered",
              "ORDERED",
              "Pending",
              "PENDING",
              "Pending Collection",
              "Processing",
              "PROCESSING",
            ]),
          supabase
            .from("lab_orders")
            .select("id", { count: "exact", head: true })
            .eq("facility_name", facility)
            .in("status", ["Reported", "Resulted", "Completed"]),
        ]);
      return [
        { data: labRes.data, error: labRes.error },
        { data: completedRes.data, error: completedRes.error },
        { data: patientRes.data, error: patientRes.error },
        { count: pendingCountRes.count, error: pendingCountRes.error },
        { count: resultedCountRes.count, error: resultedCountRes.error },
      ];
    }, [
      { data: [], error: null },
      { data: [], error: null },
      { data: [], error: null },
      { count: 0, error: null },
      { count: 0, error: null },
    ]);
    setOrders((labData as LabOrderRow[]) ?? []);
    setCompletedOrders((completedData as LabOrderRow[]) ?? []);
    setPendingCount(pendingTotal ?? 0);
    setResultedCount(resultedTotal ?? 0);
    const rows =
      (patientData as Array<{
        mrn: string | null;
        first_name: string | null;
        last_name: string | null;
        name: string | null;
        admission_time: string | null;
        gender: string | null;
      }> | null) ?? [];
    setBoardPatients(
      rows
        .filter((p): p is typeof p & { mrn: string } => !!p.mrn)
        .map((p) => ({
          mrn: p.mrn,
          name: (p.name ?? [p.first_name, p.last_name].filter(Boolean).join(" ")) || "Unknown",
          admission_time: p.admission_time,
          gender: p.gender,
        })),
    );
    setLoading(false);
    initialLoadRef.current = false;
  };

  useEffect(() => {
    load();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLoad = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void load();
      }, 300);
    };
    // Subscribe to live changes so the board re-renders the moment a lab is
    // ordered, collected, or resulted from anywhere in the system.
    const channel = supabase
      .channel(`lab-board-${facility}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "lab_orders" },
        (payload) => {
          // Instant optimistic prepend so newly-generated orders (e.g. from
          // backend SQL triggers) appear immediately without waiting for the
          // full refetch below.
          const row = payload.new as LabOrderRow | undefined;
          if (row && row.facility_name === facility) {
            setOrders((prev) => (prev.some((o) => o.id === row.id) ? prev : [row, ...prev]));
          }
        },
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "lab_orders" }, scheduleLoad)
      .on("postgres_changes", { event: "*", schema: "public", table: "patients" }, scheduleLoad)
      .subscribe();
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [facility]);

  // All lab rows for the active facility, drawn from the live global state.
  const visible = useMemo(
    () => orders.filter((o) => o.facility_name === facility),
    [orders, facility],
  );
  const tsOf = (o: LabOrderRow) => (o.created_at ? new Date(o.created_at).getTime() : 0);
  // Pending queue — every in-flight status (Ordered → Processing →
  // Pending only). The instant a row flips to Reported/Resulted the
  // realtime channel re-loads and it is evicted from this panel and
  // pushed into the "Recent Completed Labs Feed" below.
  const pending = useMemo(
    () =>
      visible
        .filter((o) => {
          const s = (o.status ?? "").toUpperCase();
          return (
            s === "ORDERED" || s === "PENDING" || s === "PENDING COLLECTION" || s === "PROCESSING"
          );
        })
        .sort((a, b) => tsOf(b) - tsOf(a))
        .slice(0, 25),
    [visible],
  );
  // For each patient currently on the Nursing Board, surface their exact
  // resulted labs — mirroring the patient chart's Recent Labs widget.
  // Real lab_orders rows win; otherwise fall back to the same deterministic
  // per-MRN panel the chart uses (e.g. Patricia Smith → BUN + Urine SG).
  const recentResulted: FeedRow[] = useMemo(() => {
    const rows: FeedRow[] = [];
    for (const o of completedOrders) {
      if (o.facility_name !== facility) continue;
      const s = (o.status ?? "").toUpperCase();
      if (s !== "RESULTED" && s !== "COMPLETED" && s !== "REPORTED") continue;
      // Critical-flagged results deserve the same loud severity treatment
      // here that the pending queue above already gives them — check the
      // structured results_data first, and fall back to scanning the
      // plain-text result_value summary for rows (e.g. ones finalized by
      // the auto-finalize sweep) that only have the string.
      const hasCritical =
        (Array.isArray(o.results_data) && o.results_data.some((r) => r.flag === "CRITICAL")) ||
        (typeof o.result_value === "string" && o.result_value.includes("[CRITICAL]"));
      rows.push({
        key: o.id,
        timestamp: o.resulted_at ?? o.collected_at ?? o.created_at,
        patient_name: o.patient_name || "Unknown",
        patient_mrn: o.patient_mrn,
        test_type: o.test_type,
        loinc: labLoincFor(o),
        result_value:
          o.result_value ??
          (Array.isArray(o.results_data) && o.results_data.length > 0
            ? (() => {
                const r = o.results_data[0];
                return `${r.test}: ${r.value} ${r.unit}${r.flag && r.flag !== "NORMAL" ? ` [${r.flag}]` : ""}`;
              })()
            : null),
        status: "Reported",
        physician: o.requested_by || attendingFor(o.facility_name, o.patient_mrn ?? o.id).name,
        hasCritical,
      });
    }

    rows.sort((a, b) => {
      const ta = a.timestamp ? new Date(a.timestamp).getTime() : 0;
      const tb = b.timestamp ? new Date(b.timestamp).getTime() : 0;
      return tb - ta;
    });
    return rows.slice(0, 150);
  }, [completedOrders, facility]);

  const runSample = async (order: LabOrderRow) => {
    setProcessing(order.id);
    await new Promise((r) => setTimeout(r, 900));
    const { data: pt } = order.patient_mrn
      ? await supabase.from("patients").select("gender").eq("mrn", order.patient_mrn).maybeSingle()
      : { data: null };
    const results = generateMockResults(
      order.test_type,
      order.clinical_condition,
      pt?.gender ?? null,
    );
    setDraft((d) => ({ ...d, [order.id]: results }));
    setProcessing(null);
    toast.success("AI sample analysis complete — review and submit.");
  };

  const submitReport = async (order: LabOrderRow) => {
    const results = draft[order.id];
    if (!results) return;
    setSubmitting(order.id);
    try {
      const summary =
        Array.isArray(results) && results.length > 0
          ? results
              .map(
                (r) =>
                  `${r.test}: ${r.value}${r.unit ? ` ${r.unit}` : ""}${r.flag && r.flag !== "NORMAL" ? ` [${r.flag}]` : ""}`,
              )
              .join(" | ")
          : `${order.test_type}: Resulted`;
      const officialAt = new Date().toISOString();
      // Guard against the stalled-order auto-finalize sweep
      // (sweep_stalled_clinical_orders(), pg_cron) racing this manual
      // submit: that DB function flips any lab_orders row stuck in
      // "Processing" for >90s straight to "Reported" with its own
      // simulated result, with no concurrency check. Without the
      // `.eq("status", "Processing")` precondition here, a tech who
      // submits a hair too late would silently overwrite — or be
      // silently overwritten by — the cron's result with no error on
      // either side. `.select("id")` lets us see how many rows the
      // UPDATE actually touched: 0 means the row had already moved off
      // "Processing" (most likely auto-finalized) before this write
      // landed, so we must not report success.
      const { data: updatedRows, error: e1 } = await supabase
        .from("lab_orders")
        .update({
          status: "Reported",
          // LabValue[] is plain JSON-shaped data; TS's structural check for
          // the recursive `Json` type doesn't match interfaces 1:1, so this
          // goes through `unknown` rather than loosening the field to `any`.
          results_data:
            results as unknown as Database["public"]["Tables"]["lab_orders"]["Update"]["results_data"],
          result_value: summary,
          collected_at: officialAt,
          resulted_at: officialAt,
        })
        .eq("id", order.id)
        .eq("status", "Processing")
        .select("id");
      if (e1) throw e1;
      if (!updatedRows || updatedRows.length === 0) {
        toast.error("This order was already finalized", {
          description:
            "The auto-finalize sweep (or another tech) resulted this order before your submit landed. Your draft was discarded — refreshing the board.",
        });
        setDraft((d) => {
          const { [order.id]: _, ...rest } = d;
          return rest;
        });
        await load();
        return;
      }
      const { error: e2 } = await supabase
        .from("patients")
        .update({ unread_labs_alert: true })
        .eq("mrn", order.patient_mrn);
      if (e2) throw e2;
      toast.success("Official report posted — RN notified.");
      setDraft((d) => {
        const { [order.id]: _, ...rest } = d;
        return rest;
      });
      await load();
    } catch (e) {
      toast.error("Failed to submit report", {
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <main className="min-h-screen bg-slate-50">
      <BoardHeader
        title={`Laboratory Workspace: ${tech.name} | ${tech.facility}`}
        subtitle={`${tech.ward} · ${pendingCount} pending · ${resultedCount} resulted`}
        badge="Lab Tech"
      />
      <div className="px-6 pt-3">
        <Link
          to="/ancillary-services"
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition"
        >
          <ArrowLeft className="h-3 w-3" /> Back to Ancillary Services
        </Link>
      </div>
      <ModuleRibbon
        module="LAB"
        context={`${facility} · Central Lab`}
        stats={[
          { label: "Pending", value: pendingCount, tone: pendingCount > 0 ? "warn" : "good" },
          { label: "Resulted", value: resultedCount, tone: "good" },
          { label: "Tech", value: tech.name },
          { label: "Mode", value: automationEnabled ? "Auto-Result" : "Manual Approval" },
        ]}
      />
      {!automationEnabled && (
        <div className="mx-6 mt-3 rounded border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-800">
          <span className="font-bold uppercase tracking-wider">Manual Approval Mode</span> — AI
          engines are OFF. Lab specimens will NOT auto-process. A tech must manually collect, run,
          and result every order below.
        </div>
      )}
      <section className="max-w-[1400px] mx-auto px-6 py-8 space-y-8">
        <div>
          <div className="rounded-sm border border-slate-300 bg-white overflow-hidden shadow-sm">
            <SectionHeader
              icon={<FlaskConical className="h-3.5 w-3.5" />}
              title={`Pending Lab Requests — ${facility}`}
              subtitle="Ring-fenced queue · Live"
              right={
                <span className="font-mono">
                  {pending.length} OPEN
                  {pendingCount > pending.length && ` (+${pendingCount - pending.length} more)`}
                </span>
              }
            />
            {loading ? (
              <div className="p-4">
                <TableSkeleton rows={4} columns={3} />
              </div>
            ) : pending.length === 0 ? (
              <EmptyState description={`Queue clear — no pending lab orders for ${facility}.`} />
            ) : (
              <ul className="divide-y divide-slate-200">
                {pending.map((o) => {
                  const results = draft[o.id];
                  const hasCritical = (results ?? []).some((r) => r.flag === "CRITICAL");
                  return (
                    <li
                      key={o.id}
                      className={cn(
                        "p-5",
                        severityRowVariants({ severity: hasCritical ? "critical" : "none" }),
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900">
                            {o.patient_name}{" "}
                            <span className="text-xs font-normal text-slate-500">
                              · {o.patient_mrn}
                            </span>
                          </div>
                          <div className="mt-0.5 text-xs text-slate-600">
                            <span className="font-medium text-[#0c2340]">{o.test_type}</span>
                            {o.clinical_condition && <> · Dx: {o.clinical_condition}</>}
                          </div>
                          <LoincLine loinc={labLoincFor(o)} />
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            Requested by {o.requested_by} · {formatDateTime(o.created_at)}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {(() => {
                            const s = (o.status ?? "").toUpperCase();
                            const label = s === "ORDERED" ? "Ordered" : "Processing";
                            return (
                              <StatusBadge
                                status={s === "ORDERED" ? "info" : "warning"}
                                label={label}
                              />
                            );
                          })()}
                          {!results && (
                            <button
                              {...gate("btn_run_lab_sample", () => runSample(o))}
                              disabled={processing === o.id || !can("btn_run_lab_sample")}
                              className="inline-flex items-center gap-1.5 rounded-md bg-[#2d8a9e] hover:bg-[#34a0b6] disabled:opacity-60 disabled:cursor-not-allowed text-white px-3 h-9 text-xs font-semibold transition shadow-sm"
                            >
                              {processing === o.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="h-3.5 w-3.5" />
                              )}
                              {processing === o.id ? "Analyzing…" : "⚙️ Run Sample (AI Autogen)"}
                            </button>
                          )}
                          {results && (
                            <span className="inline-flex items-center gap-1">
                              <button
                                {...gate("btn_submit_report", () => submitReport(o))}
                                disabled={submitting === o.id || !can("btn_submit_report")}
                                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed text-white px-3 h-9 text-xs font-semibold transition shadow-sm"
                              >
                                {submitting === o.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                )}
                                {submitting === o.id ? "Posting…" : "Submit Official Report"}
                              </button>
                              <InfoHint text="Final, irreversible release: sets lab_orders.status = Reported, flags patients.unread_labs_alert = true, and makes results visible in the patient chart. Draft edits are locked after submission." />
                            </span>
                          )}
                        </div>
                      </div>

                      {results && (
                        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 overflow-hidden">
                          <table className="w-full text-xs">
                            <thead className="bg-slate-100 text-slate-600">
                              <tr>
                                <th className="text-left px-3 py-2 font-semibold">Test</th>
                                <th className="text-left px-3 py-2 font-semibold">Value</th>
                                <th className="text-left px-3 py-2 font-semibold">Range</th>
                                <th className="text-left px-3 py-2 font-semibold">
                                  <span className="inline-flex items-center gap-1">
                                    Flag
                                    <InfoHint text="H = above reference range · L = below reference range · CRITICAL = panic-level result requiring immediate clinical action · NORMAL = within range." />
                                  </span>
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {results.map((r, i) => (
                                <tr
                                  key={i}
                                  className={cn(
                                    "border-t border-slate-200",
                                    severityRowVariants({
                                      severity: r.flag === "CRITICAL" ? "critical" : "none",
                                    }),
                                  )}
                                >
                                  <td className="px-3 py-2 font-medium text-slate-800">
                                    {r.test}
                                    <LoincLine loinc={labLoincFor({ test_type: r.test })} />
                                  </td>
                                  <td className="px-3 py-2 tabular-nums">
                                    {r.value} {r.unit}
                                  </td>
                                  <td className="px-3 py-2 text-slate-500">{r.range}</td>
                                  <td className="px-3 py-2">
                                    <StatusBadge
                                      status={
                                        r.flag === "CRITICAL"
                                          ? "critical"
                                          : r.flag === "H" || r.flag === "L"
                                            ? "warning"
                                            : "success"
                                      }
                                      label={r.flag}
                                    />
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <div>
          <div className="rounded-sm border border-slate-300 bg-white overflow-hidden shadow-sm">
            <SectionHeader
              tone="teal"
              icon={<span>🗄️</span>}
              title={`Recent Completed Labs Feed — ${facility}`}
              subtitle={`Auto-Updating · Newest first · ${recentResulted.length} entries${resultedCount > recentResulted.length ? ` (+${resultedCount - recentResulted.length} more)` : ""}`}
              right={<span className="font-mono">LIVE</span>}
            />
            <div className="scroll-feed">
              <table className="w-full text-xs">
                <thead className="bg-[#0c2340] text-slate-100 sticky top-0 z-10">
                  <tr>
                    <th className="text-left px-3 py-2 text-[10px] font-bold uppercase tracking-[0.18em]">
                      Timestamp
                    </th>
                    <th className="text-left px-3 py-2 text-[10px] font-bold uppercase tracking-[0.18em]">
                      Patient
                    </th>
                    <th className="text-left px-3 py-2 text-[10px] font-bold uppercase tracking-[0.18em]">
                      MRN
                    </th>
                    <th className="text-left px-3 py-2 text-[10px] font-bold uppercase tracking-[0.18em]">
                      Test
                    </th>
                    <th className="text-left px-3 py-2 text-[10px] font-bold uppercase tracking-[0.18em]">
                      Status
                    </th>
                    <th className="text-left px-3 py-2 text-[10px] font-bold uppercase tracking-[0.18em]">
                      Physician
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {recentResulted.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-0">
                        <EmptyState
                          className="border-0 rounded-none"
                          description={`No completed labs yet for patients currently on the Nursing Board at ${facility}.`}
                        />
                      </td>
                    </tr>
                  ) : (
                    recentResulted.map((o, i) => (
                      <tr
                        key={o.key}
                        className={`border-t border-slate-200 ${i % 2 === 0 ? "bg-white" : "bg-slate-50/70"} hover:bg-cyan-50/50 transition-colors`}
                      >
                        {/*
                          Per the CSS table-rendering spec, a border set on a
                          <tr> is never painted under border-collapse:
                          separate — only td/th borders render. So the
                          critical accent stripe (same treatment as the
                          pending-queue table above) goes on the first <td>,
                          matching finance-board.tsx's Coverage Gaps table.
                        */}
                        <td
                          className={cn(
                            severityRowVariants({ severity: o.hasCritical ? "critical" : "none" }),
                            "pr-3 py-2 tabular-nums text-slate-700 whitespace-nowrap",
                          )}
                        >
                          {formatDateTime(o.timestamp, { seconds: true, empty: "Just now" })}
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-900">
                          {o?.patient_name ?? "Unknown"}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-600">
                          {o?.patient_mrn ?? "—"}
                        </td>
                        <td className="px-3 py-2 text-slate-800">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium">{o?.test_type ?? "Unknown"}</span>
                            {o.hasCritical && <StatusBadge status="critical" label="CRITICAL" />}
                          </div>
                          <LoincLine loinc={o.loinc} />
                          {o.result_value && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {resultForSex(
                                o.test_type,
                                o.result_value,
                                boardPatients.find((p) => p.mrn === o.patient_mrn)?.gender,
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <StatusBadge status="success" label={o?.status ?? "Reported"} />
                        </td>
                        <td className="px-3 py-2 text-slate-700">{o.physician}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
