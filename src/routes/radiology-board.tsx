import { createFileRoute, Link } from "@tanstack/react-router";
import { formatDateTime } from "@/lib/format";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Loader2, Scan, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { BoardHeader } from "@/components/BoardShell";
import { ModuleRibbon, SectionHeader } from "@/components/ClinicalShell";
import { supabase } from "@/integrations/supabase/client";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { InfoHint } from "@/components/ui/info-hint";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/common/StatusBadge";
import { EmptyState } from "@/components/common/EmptyState";
import { LoadingValue, TableSkeleton } from "@/components/common/LoadingSkeleton";
import { InlineError } from "@/components/common/InlineError";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { pageTitle } from "@/lib/page-title";
import { readFailed } from "@/lib/read-error";

import { imagingCodesLine } from "@/lib/imaging-codes";
import { radOrderState } from "@/lib/order-status";
import { reportSigner } from "@/lib/radiology-reports";

export const Route = createFileRoute("/radiology-board")({
  head: () => ({
    meta: [
      { title: pageTitle("Radiology") },
      {
        name: "description",
        content:
          "Radiology workspace — pending imaging orders and recently reported studies for the active facility.",
      },
    ],
  }),
  component: RadiologyBoard,
});

interface RadRow {
  id: string;
  patient_mrn: string;
  patient_name: string | null;
  facility_name: string | null;
  requested_by: string | null;
  exam_type: string;
  modality: string | null;
  body_part: string | null;
  clinical_indication: string | null;
  snomed_code: string | null;
  snomed_display: string | null;
  contrast: boolean | null;
  status: string | null;
  impression: string | null;
  report_text: string | null;
  ordered_at: string | null;
  resulted_at: string | null;
  created_at: string | null;
}

function RadiologyBoard() {
  const { facility } = useFacility();
  const radiologist = useActiveStaff("Rad");
  const { can, gate } = useRolePermissions("Rad");
  const automationEnabled = useAutomationEnabled();
  const [orders, setOrders] = useState<RadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftImpression, setDraftImpression] = useState<Record<string, string>>({});
  const [draftReport, setDraftReport] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const initialLoadRef = useRef(true);
  // Which read is the latest: an answer for the facility chosen before is not shown under this one.
  const readRef = useRef(0);

  const load = async () => {
    const mine = ++readRef.current;
    if (initialLoadRef.current) setLoading(true);
    const { data, error } = await fetchWithTimeout(
      async () => {
        const res = await supabase
          .from("radiology_orders")
          .select(
            "id, patient_mrn, patient_name, facility_name, requested_by, exam_type, modality, body_part, clinical_indication, snomed_code, snomed_display, contrast, status, impression, report_text, ordered_at, resulted_at, created_at",
          )
          .eq("facility_name", facility)
          .order("created_at", { ascending: false })
          .limit(300);
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    );
    if (mine !== readRef.current) return;
    setLoadError(error ? error.message : null);
    if (error) {
      setLoading(false);
      return;
    }
    setOrders((data as RadRow[]) ?? []);
    setLoading(false);
    initialLoadRef.current = false;
  };

  useEffect(() => {
    // Nothing is known yet about a facility that was just chosen.
    initialLoadRef.current = true;
    load();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void load();
      }, 300);
    };
    const channel = supabase
      .channel(`rad-board-${facility}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "radiology_orders" }, schedule)
      .subscribe();
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facility]);

  const visible = useMemo(
    () => orders.filter((o) => o.facility_name === facility),
    [orders, facility],
  );

  const pending = useMemo(
    () =>
      visible
        .filter((o) => radOrderState(o.status) === "waiting")
        .sort((a, b) => (b.ordered_at ?? "").localeCompare(a.ordered_at ?? "")),
    [visible],
  );

  const reported = useMemo(
    () =>
      visible
        .filter((o) => radOrderState(o.status) === "resulted")
        .sort((a, b) =>
          (b.resulted_at ?? b.created_at ?? "").localeCompare(a.resulted_at ?? a.created_at ?? ""),
        )
        .slice(0, 150),
    [visible],
  );

  const reportedColumns = useMemo((): DataTableColumn<RadRow>[] => {
    const at = (o: RadRow) => o.resulted_at ?? o.created_at;
    const atText = (o: RadRow) => formatDateTime(at(o), { seconds: true, empty: "Just now" });
    return [
      {
        id: "time",
        header: "Timestamp",
        value: at,
        text: atText,
        cell: atText,
        className: "whitespace-nowrap",
      },
      {
        id: "patient",
        header: "Patient",
        value: (o) => o.patient_name ?? "Unknown",
        className: "whitespace-nowrap font-medium text-ink",
      },
      {
        id: "mrn",
        header: "MRN",
        value: (o) => o.patient_mrn,
        className: "whitespace-nowrap font-mono",
      },
      {
        id: "exam",
        header: "Exam",
        value: (o) => o.exam_type,
        text: (o) => [o.exam_type, o.impression].filter(Boolean).join(" — "),
        cell: (o) => (
          <>
            <div className="font-medium text-ink">{o.exam_type}</div>
            <div className="mt-0.5 font-mono text-[11px] text-ink-3">{imagingCodesLine(o)}</div>
            {o.impression && (
              <div className="mt-0.5 line-clamp-2 text-xs text-ink-3">{o.impression}</div>
            )}
          </>
        ),
      },
      { id: "modality", header: "Modality", value: (o) => o.modality },
      { id: "site", header: "Body Site", value: (o) => o.body_part },
      {
        id: "status",
        header: "Status",
        value: () => "Reported",
        cell: () => <StatusBadge status="success" label="Reported" />,
      },
      {
        id: "radiologist",
        header: "Radiologist",
        value: (o) => reportSigner(o.report_text) ?? "Not recorded",
      },
    ];
  }, []);

  const selected = pending.find((o) => o.id === selectedId) ?? pending[0] ?? null;

  const submitManualReport = async (order: RadRow) => {
    const impression = (draftImpression[order.id] ?? "").trim();
    const reportText = (draftReport[order.id] ?? "").trim();
    if (!impression) {
      toast.error("Enter an impression before submitting.");
      return;
    }
    setSubmitting(order.id);
    try {
      const officialAt = new Date().toISOString();
      const { error } = await supabase
        .from("radiology_orders")
        .update({
          status: "Reported",
          impression,
          report_text: reportText || impression,
          resulted_at: officialAt,
        })
        .eq("id", order.id);
      if (error) throw error;
      toast.success("Official report posted.");
      setDraftImpression((d) => {
        const { [order.id]: _, ...rest } = d;
        return rest;
      });
      setDraftReport((d) => {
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

  // Until a read has succeeded, "0 pending" would be a guess. After a failed one the last list stays, and says so.
  const countsKnown = !loading && !(loadError && initialLoadRef.current);
  const problem =
    loadError &&
    readFailed("The imaging orders", loadError) +
      (initialLoadRef.current ? "" : " What is shown may be out of date.");

  return (
    <main className="min-h-screen bg-slate-50">
      <BoardHeader
        title={`Radiology Workspace: ${radiologist.name} | ${radiologist.facility}`}
        subtitle={
          countsKnown
            ? `${radiologist.ward} · ${pending.length} pending · ${reported.length} reported`
            : radiologist.ward
        }
        badge="Radiology"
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
        module="RAD"
        context={`${facility} · Central Radiology`}
        stats={[
          {
            label: "Pending",
            value: (
              <LoadingValue loading={loading} failed={!countsKnown}>
                {pending.length}
              </LoadingValue>
            ),
            tone: countsKnown ? (pending.length > 0 ? "warn" : "good") : "default",
          },
          {
            label: "Reported",
            value: (
              <LoadingValue loading={loading} failed={!countsKnown}>
                {reported.length}
              </LoadingValue>
            ),
            tone: countsKnown ? "good" : "default",
          },
          { label: "Radiologist on duty", value: radiologist.name },
          {
            label: "Mode",
            value:
              automationEnabled === null
                ? "Checking"
                : automationEnabled
                  ? "Auto-Report"
                  : "Verification",
          },
        ]}
      />
      {automationEnabled === false && (
        <div className="mx-4 mt-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-800 md:mx-6">
          <span className="font-bold uppercase tracking-wider">Verification Mode</span> — AI engines
          are OFF. Studies must be finalized manually by the radiologist below.
        </div>
      )}
      <section className="space-y-4 p-4 md:px-6">
        <div>
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-sm">
            <SectionHeader
              icon={<Scan className="h-3.5 w-3.5" />}
              title={`Pending Imaging Orders — ${facility}`}
              subtitle="Live"
              right={
                <span className="font-mono">
                  <LoadingValue loading={loading} failed={!countsKnown}>
                    {pending.length}
                  </LoadingValue>{" "}
                  OPEN
                </span>
              }
            />
            {!loading && problem && (
              <div className="p-4">
                <InlineError message={problem} onRetry={load} />
              </div>
            )}
            {loading ? (
              <div className="p-4">
                <TableSkeleton rows={4} columns={3} />
              </div>
            ) : pending.length === 0 ? (
              problem ? null : (
                <EmptyState
                  description={`Queue clear — no pending imaging orders for ${facility}.`}
                />
              )
            ) : (
              <ul className="divide-y divide-slate-200">
                {pending.map((o) => {
                  const isSel = selected?.id === o.id;
                  // The column holds "ordered" or "Ordered", depending on what wrote the order.
                  const status = o.status || "Ordered";
                  return (
                    <li
                      key={o.id}
                      onClick={() => setSelectedId(o.id)}
                      className={`p-4 cursor-pointer hover:bg-amber-50/40 transition ${isSel ? "bg-amber-50/60" : ""}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900">
                            {o.patient_name ?? "Unknown"}{" "}
                            <span className="text-xs font-normal text-slate-500">
                              · {o.patient_mrn}
                            </span>
                          </div>
                          <div className="mt-0.5 text-xs text-slate-600">
                            <span className="font-medium text-navy-ink">{o.exam_type}</span>
                            {o.modality && <> · {o.modality}</>}
                            {o.body_part && <> · {o.body_part}</>}
                          </div>
                          {o.clinical_indication && (
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              Indication: {o.clinical_indication}
                            </div>
                          )}
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            Requested by {o.requested_by ?? "—"} · {formatDateTime(o.ordered_at)}
                          </div>
                          <div className="mt-0.5 text-[11px] font-mono text-slate-500">
                            {imagingCodesLine(o)}
                          </div>
                          {o.snomed_display && (
                            <div className="text-[11px] text-slate-500">{o.snomed_display}</div>
                          )}
                        </div>
                        <StatusBadge
                          status={status.toLowerCase() === "ordered" ? "info" : "warning"}
                          label={status.charAt(0).toUpperCase() + status.slice(1)}
                        />
                      </div>

                      {isSel && (
                        <div
                          className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div>
                            <Label
                              htmlFor={`impression-${o.id}`}
                              required
                              className="mb-1 block text-[11px] font-semibold text-slate-600"
                            >
                              Impression
                            </Label>
                            <input
                              id={`impression-${o.id}`}
                              required
                              type="text"
                              value={draftImpression[o.id] ?? ""}
                              onChange={(e) =>
                                setDraftImpression((d) => ({ ...d, [o.id]: e.target.value }))
                              }
                              placeholder="e.g. No acute cardiopulmonary abnormality."
                              className="h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-base md:text-[max(0.8125rem,11px)]"
                            />
                          </div>
                          <div>
                            <Label
                              htmlFor={`report-${o.id}`}
                              className="mb-1 block text-[11px] font-semibold text-slate-600"
                            >
                              Full Report (optional — defaults to impression)
                            </Label>
                            <textarea
                              id={`report-${o.id}`}
                              value={draftReport[o.id] ?? ""}
                              onChange={(e) =>
                                setDraftReport((d) => ({ ...d, [o.id]: e.target.value }))
                              }
                              rows={4}
                              placeholder="Findings, technique, comparison, impression…"
                              className="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base md:text-[max(0.8125rem,11px)]"
                            />
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              {...gate("btn_submit_radiology_report", () => submitManualReport(o))}
                              disabled={
                                submitting === o.id ||
                                !can("btn_submit_radiology_report") ||
                                !(draftImpression[o.id] ?? "").trim()
                              }
                              className="inline-flex items-center gap-1.5 rounded-md bg-teal-fill hover:bg-teal-fill/90 disabled:opacity-60 disabled:cursor-not-allowed text-white px-3 h-9 text-xs font-semibold transition shadow-sm"
                            >
                              {submitting === o.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              )}
                              {submitting === o.id ? "Posting…" : "Submit Official Report"}
                            </button>
                            <InfoHint text="Final, irreversible release: sets radiology_orders.status = Reported, writes the impression and report text, and makes the study visible as a completed read." />
                          </div>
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
              icon={<span>🖼️</span>}
              title={`Recent Completed Studies — ${facility}`}
              subtitle={`Auto-Updating · Newest first`}
              right={<span className="font-mono">LIVE</span>}
            />
            <DataTable
              id="radiology-reported"
              label="Recent completed studies"
              columns={reportedColumns}
              rows={reported}
              rowKey={(o) => o.id}
              loading={loading}
              error={problem}
              onRetry={load}
              head="navy"
              className="[&_:is(th,td):first-child]:pl-4 [&_:is(th,td):last-child]:pr-4 [&_table]:min-w-[960px]"
              empty={
                <EmptyState
                  className="border-0 rounded-none"
                  description={`No reported imaging studies yet at ${facility}.`}
                />
              }
            />
          </div>
        </div>
      </section>
    </main>
  );
}
