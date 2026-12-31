import { createFileRoute, Link } from "@tanstack/react-router";
import { formatDateTime } from "@/lib/format";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Loader2, FlaskConical, CheckCircle2, TestTube } from "lucide-react";
import { BoardHeader } from "@/components/BoardShell";
import { ModuleRibbon, SectionHeader } from "@/components/ClinicalShell";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { resultForSex } from "@/lib/sex-specific-labs";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { InfoHint } from "@/components/ui/info-hint";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/common/StatusBadge";
import { EmptyState } from "@/components/common/EmptyState";
import { LoadingValue, TableSkeleton } from "@/components/common/LoadingSkeleton";
import { InlineError } from "@/components/common/InlineError";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { severityRowVariants } from "@/components/common/SeverityRow";
import { labLoincFor } from "@/lib/lab-loinc-map";
import {
  canSimulate,
  labSummary,
  releaseProblem,
  simulateLab,
  type LabValue,
} from "@/lib/lab-samples";
import { LAB_STATUSES, labOrderState } from "@/lib/order-status";
import { titleHead } from "@/lib/page-title";
import { readFailed } from "@/lib/read-error";

const OPEN_STATUSES = [...LAB_STATUSES.waiting, ...LAB_STATUSES.active];

export const Route = createFileRoute("/lab-board")({
  head: titleHead("Laboratory"),
  component: LabBoard,
});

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
  /** The two totals of this facility were read. */
  const [countsRead, setCountsRead] = useState(false);
  const [countsError, setCountsError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const initialLoadRef = useRef(true);
  // Which read is the latest: an answer for the facility chosen before is not shown under this one.
  const readRef = useRef(0);

  const load = async () => {
    const mine = ++readRef.current;
    if (initialLoadRef.current) setLoading(true);
    const [
      { data: labData, error: labError },
      { data: completedData, error: completedError },
      { data: patientData, error: patientError },
      { count: pendingTotal, error: pendingError },
      { count: resultedTotal, error: resultedError },
    ] = await fetchWithTimeout(async () => {
      const [labRes, completedRes, patientRes, pendingCountRes, resultedCountRes] =
        await Promise.all([
          supabase
            .from("lab_orders")
            .select("*")
            .eq("facility_name", facility)
            .in("status", OPEN_STATUSES)
            .order("created_at", { ascending: false })
            .limit(250),
          supabase
            .from("lab_orders")
            .select("*")
            .eq("facility_name", facility)
            .in("status", [...LAB_STATUSES.resulted])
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
            .in("status", OPEN_STATUSES),
          supabase
            .from("lab_orders")
            .select("id", { count: "exact", head: true })
            .eq("facility_name", facility)
            .in("status", [...LAB_STATUSES.resulted]),
        ]);
      return [
        { data: labRes.data, error: labRes.error },
        { data: completedRes.data, error: completedRes.error },
        { data: patientRes.data, error: patientRes.error },
        { count: pendingCountRes.count, error: pendingCountRes.error },
        { count: resultedCountRes.count, error: resultedCountRes.error },
      ];
    }, [
      { data: null, error: DATABASE_TIMEOUT },
      { data: null, error: DATABASE_TIMEOUT },
      { data: null, error: DATABASE_TIMEOUT },
      { count: null, error: DATABASE_TIMEOUT },
      { count: null, error: DATABASE_TIMEOUT },
    ]);
    if (mine !== readRef.current) return;
    const failed = labError ?? completedError;
    setLoadError(failed ? failed.message : null);
    if (failed) {
      setLoading(false);
      return;
    }
    setOrders((labData as LabOrderRow[]) ?? []);
    setCompletedOrders((completedData as LabOrderRow[]) ?? []);
    const countError = pendingError ?? resultedError;
    setCountsRead(!countError);
    setCountsError(countError ? countError.message : null);
    if (!countError) {
      setPendingCount(pendingTotal ?? 0);
      setResultedCount(resultedTotal ?? 0);
    }
    const rows =
      (patientData as Array<{
        mrn: string | null;
        first_name: string | null;
        last_name: string | null;
        name: string | null;
        admission_time: string | null;
        gender: string | null;
      }> | null) ?? [];
    // After a failed read the patients of an earlier one stay, unless another facility was chosen since.
    if (!patientError || initialLoadRef.current)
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
    // Nothing is known yet about a facility that was just chosen.
    initialLoadRef.current = true;
    setCountsRead(false);
    setCountsError(null);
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
        .filter((o) => ["waiting", "active"].includes(labOrderState(o.status) ?? ""))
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
      if (labOrderState(o.status) !== "resulted") continue;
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
        physician: o.requested_by || "Not recorded",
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

  const feedColumns = useMemo((): DataTableColumn<FeedRow>[] => {
    const genderOf = new Map(boardPatients.map((p) => [p.mrn, p.gender]));
    const resultOf = (o: FeedRow) =>
      o.result_value && resultForSex(o.test_type, o.result_value, genderOf.get(o.patient_mrn));
    return [
      {
        id: "time",
        header: "Timestamp",
        value: (o) => o.timestamp,
        text: (o) => formatDateTime(o.timestamp, { seconds: true, empty: "Just now" }),
        cell: (o) => formatDateTime(o.timestamp, { seconds: true, empty: "Just now" }),
        className: "whitespace-nowrap",
      },
      {
        id: "patient",
        header: "Patient",
        value: (o) => o.patient_name,
        className: "whitespace-nowrap font-medium text-ink",
      },
      {
        id: "mrn",
        header: "MRN",
        value: (o) => o.patient_mrn,
        className: "whitespace-nowrap font-mono",
      },
      {
        id: "test",
        header: "Test",
        value: (o) => o.test_type,
        text: (o) => [o.test_type, resultOf(o)].filter(Boolean).join(" — "),
        cell: (o) => (
          <>
            <div className="flex items-center gap-1.5">
              <span className="font-medium text-ink">{o.test_type ?? "Unknown"}</span>
              {o.hasCritical && <StatusBadge status="critical" label="CRITICAL" />}
            </div>
            <LoincLine loinc={o.loinc} />
            {o.result_value && <div className="mt-0.5 text-xs text-ink-3">{resultOf(o)}</div>}
          </>
        ),
      },
      {
        id: "status",
        header: "Status",
        value: (o) => o.status,
        cell: (o) => <StatusBadge status="success" label={o.status ?? "Reported"} />,
      },
      {
        id: "physician",
        header: "Physician",
        value: (o) => o.physician,
        className: "whitespace-nowrap",
      },
    ];
  }, [boardPatients]);

  // The specimen is taken: the order moves to Processing, and only then can it be run. A collection time that is
  // already on the order (automation stamps it before the status) is kept.
  const collect = async (order: LabOrderRow) => {
    setProcessing(order.id);
    const move = (row: { collected_at?: string }) =>
      supabase
        .from("lab_orders")
        .update({ status: "Processing", ...row })
        .eq("id", order.id)
        .eq("status", order.status!);
    let { data, error } = await move({ collected_at: new Date().toISOString() })
      .is("collected_at", null)
      .select("id");
    if (!error && !data?.length) ({ data, error } = await move({}).select("id"));
    setProcessing(null);
    if (error) toast.error("Could not record the collection", { description: error.message });
    else if (!data?.length)
      toast.error("This order was changed by someone else", {
        description: "Nothing was written. The list has been read again.",
      });
    else toast.success(`Specimen collected for ${order.test_type}.`);
    await load();
  };

  const runSample = async (order: LabOrderRow) => {
    setProcessing(order.id);
    await new Promise((r) => setTimeout(r, 900));
    const { data: pt } = order.patient_mrn
      ? await supabase
          .from("patients")
          .select("gender, diagnosis")
          .eq("mrn", order.patient_mrn)
          .maybeSingle()
      : { data: null };
    const results = simulateLab(order, {
      diagnosis: order.clinical_condition || pt?.diagnosis,
      sex: pt?.gender,
    });
    setProcessing(null);
    if (!results) {
      toast.error(`${order.test_type} cannot be simulated`, {
        description: "Nothing was drafted.",
      });
      return;
    }
    setDraft((d) => ({ ...d, [order.id]: results }));
    toast.success("AI sample analysis complete — review and submit.");
  };

  const submitReport = async (order: LabOrderRow) => {
    const results = draft[order.id];
    const problem = releaseProblem(order, results);
    if (problem) {
      toast.error("The report cannot be released", { description: problem });
      return;
    }
    setSubmitting(order.id);
    try {
      // Guard against the stalled-order auto-finalize sweep
      // (sweep_stalled_clinical_orders(), pg_cron) racing this manual
      // submit: that DB function flips any lab_orders row stuck in
      // "Processing" for >90s straight to "Reported" with its own
      // simulated result. `.select("id")` lets us see how many rows the
      // UPDATE actually touched: 0 means the row had already moved off
      // "Processing" before this write landed, so we must not report
      // success. The collection time was recorded when the specimen was
      // taken and is not written here.
      const { data: updatedRows, error: e1 } = await supabase
        .from("lab_orders")
        .update({
          status: "Reported",
          // LabValue[] is plain JSON-shaped data; TS's structural check for
          // the recursive `Json` type doesn't match interfaces 1:1, so this
          // goes through `unknown` rather than loosening the field to `any`.
          results_data:
            results as unknown as Database["public"]["Tables"]["lab_orders"]["Update"]["results_data"],
          result_value: labSummary(results),
          resulted_at: new Date().toISOString(),
        })
        .eq("id", order.id)
        .in("status", [...LAB_STATUSES.active])
        .select("id");
      if (e1) throw e1;
      if (!updatedRows || updatedRows.length === 0) {
        toast.error("Nothing was released", {
          description:
            "This order is no longer in processing: it was resulted, cancelled or changed elsewhere. Your draft is kept while the order is open.",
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

  // Until a read has succeeded, "0 pending" would be a guess. After a failed one the last lists stay, and say so.
  const listsRead = !loading && !initialLoadRef.current;
  const countsKnown = !loading && countsRead;
  const problem =
    loadError &&
    readFailed("The lab orders", loadError) +
      (listsRead ? " What is shown may be out of date." : "");

  return (
    <main className="min-h-screen bg-slate-50">
      <BoardHeader
        title={`Laboratory Workspace: ${tech.name} | ${tech.facility}`}
        subtitle={
          countsKnown
            ? `${tech.ward} · ${pendingCount} pending · ${resultedCount} resulted`
            : tech.ward
        }
        badge="Lab Tech"
      />
      <div className="px-4 py-2 md:px-6">
        <Link
          to="/ancillary-services"
          className="inline-flex h-10 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition md:h-8"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Ancillary Services
        </Link>
      </div>
      <ModuleRibbon
        module="LAB"
        context={`${facility} · Central Lab`}
        stats={[
          {
            label: "Pending",
            value: (
              <LoadingValue loading={loading} failed={!countsKnown}>
                {pendingCount}
              </LoadingValue>
            ),
            tone: countsKnown ? (pendingCount > 0 ? "warn" : "good") : "default",
          },
          {
            label: "Resulted",
            value: (
              <LoadingValue loading={loading} failed={!countsKnown}>
                {resultedCount}
              </LoadingValue>
            ),
            tone: countsKnown ? "good" : "default",
          },
          { label: "Tech on duty", value: tech.name },
          {
            label: "Mode",
            value:
              automationEnabled === null
                ? "Checking"
                : automationEnabled
                  ? "Auto-Result"
                  : "Manual Approval",
          },
        ]}
      />
      {automationEnabled === false && (
        <div className="mx-4 mt-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-800 md:mx-6">
          <span className="font-bold uppercase tracking-wider">Manual Approval Mode</span> — AI
          engines are OFF. Lab specimens will NOT auto-process. A tech must manually collect, run,
          and result every order below.
        </div>
      )}
      <section className="space-y-4 p-4 md:px-6">
        <div>
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-sm">
            <SectionHeader
              icon={<FlaskConical className="h-3.5 w-3.5" />}
              title={`Pending Lab Requests — ${facility}`}
              subtitle="Ring-fenced queue · Live"
              right={
                <span className="font-mono">
                  <LoadingValue loading={loading} failed={!!loadError && !listsRead}>
                    {pending.length}
                  </LoadingValue>{" "}
                  OPEN
                  {countsKnown &&
                    pendingCount > pending.length &&
                    ` (+${pendingCount - pending.length} more)`}
                </span>
              }
            />
            {!loading && problem && (
              <div className="p-4">
                <InlineError message={problem} onRetry={load} />
              </div>
            )}
            {!loading && !problem && countsError && (
              <div className="p-4">
                <InlineError message={readFailed("The lab totals", countsError)} onRetry={load} />
              </div>
            )}
            {loading ? (
              <div className="p-4">
                <TableSkeleton rows={4} columns={3} />
              </div>
            ) : pending.length === 0 ? (
              problem ? null : (
                <EmptyState description={`Queue clear — no pending lab orders for ${facility}.`} />
              )
            ) : (
              <ul className="divide-y divide-slate-200">
                {pending.map((o) => {
                  const results = draft[o.id];
                  const isWaiting = labOrderState(o.status) === "waiting";
                  const hasCritical = (results ?? []).some((r) => r.flag === "CRITICAL");
                  return (
                    <li
                      key={o.id}
                      className={cn(
                        "py-4 pr-4",
                        severityRowVariants({ severity: hasCritical ? "critical" : "none" }),
                        "ml-0",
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
                            <span className="font-medium text-navy-ink">{o.test_type}</span>
                            {o.clinical_condition && <> · Dx: {o.clinical_condition}</>}
                          </div>
                          <LoincLine loinc={labLoincFor(o)} />
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            Requested by {o.requested_by || "Not recorded"} ·{" "}
                            {formatDateTime(o.created_at)}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {(() => {
                            const waiting = labOrderState(o.status) === "waiting";
                            return (
                              <StatusBadge
                                status={waiting ? "info" : "warning"}
                                label={waiting ? "Ordered" : "Processing"}
                              />
                            );
                          })()}
                          {isWaiting && (
                            <button
                              {...gate("btn_run_lab_sample", () => collect(o))}
                              disabled={processing === o.id || !can("btn_run_lab_sample")}
                              className="inline-flex items-center gap-1.5 rounded-md bg-teal-fill hover:bg-teal-fill/90 disabled:opacity-60 disabled:cursor-not-allowed text-white px-3 h-9 text-xs font-semibold transition shadow-sm"
                            >
                              {processing === o.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <TestTube className="h-3.5 w-3.5" />
                              )}
                              Collect specimen
                            </button>
                          )}
                          {!results && !isWaiting && !canSimulate(o) && (
                            <span className="text-xs text-slate-600">
                              This test cannot be simulated here. It stays open until the laboratory
                              reports it.
                            </span>
                          )}
                          {!results && !isWaiting && canSimulate(o) && (
                            <button
                              {...gate("btn_run_lab_sample", () => runSample(o))}
                              disabled={processing === o.id || !can("btn_run_lab_sample")}
                              className="inline-flex items-center gap-1.5 rounded-md bg-teal-fill hover:bg-teal-fill/90 disabled:opacity-60 disabled:cursor-not-allowed text-white px-3 h-9 text-xs font-semibold transition shadow-sm"
                            >
                              {processing === o.id && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              )}
                              {processing === o.id ? "Analyzing…" : "⚙️ Run Sample (AI Autogen)"}
                            </button>
                          )}
                          {results && !isWaiting && (
                            <span className="inline-flex items-center gap-1">
                              <button
                                {...gate("btn_submit_report", () => submitReport(o))}
                                disabled={submitting === o.id || !can("btn_submit_report")}
                                className="inline-flex items-center gap-1.5 rounded-md bg-teal-fill hover:bg-teal-fill/90 disabled:opacity-60 disabled:cursor-not-allowed text-white px-3 h-9 text-xs font-semibold transition shadow-sm"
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
                        <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50">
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
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-sm">
            <SectionHeader
              tone="teal"
              icon={<span>🗄️</span>}
              title={`Recent Completed Labs Feed — ${facility}`}
              subtitle={`Auto-Updating · Newest first${loading || (loadError && recentResulted.length === 0) ? "" : ` · ${recentResulted.length} entries`}${countsKnown && resultedCount > recentResulted.length ? ` (+${resultedCount - recentResulted.length} more)` : ""}`}
              right={<span className="font-mono">LIVE</span>}
            />
            <DataTable
              id="lab-completed"
              label="Recent completed labs"
              columns={feedColumns}
              rows={recentResulted}
              rowKey={(o) => o.key}
              severity={(o) => (o.hasCritical ? "critical" : "none")}
              loading={loading}
              error={problem}
              onRetry={load}
              head="navy"
              className="[&_:is(th,td):first-child]:pl-4 [&_:is(th,td):last-child]:pr-4 [&_table]:min-w-[960px]"
              empty={
                <EmptyState
                  className="border-0 rounded-none"
                  description={`No completed labs yet for patients currently on the Nursing Board at ${facility}.`}
                />
              }
            />
          </div>
        </div>
      </section>
    </main>
  );
}
