import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { StatusBadge } from "@/components/common/StatusBadge";
import { DetailSection, WorkQueue } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { InfoHint } from "@/components/ui/info-hint";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { approveMrnCoding, runSixStreamPipeline } from "@/lib/coding-pipeline";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { approvalDue, codedParts, type CodingAudit } from "./coding-audit";

const LIMIT = 150;

async function readAudits(which: "open" | "approved") {
  return fetchWithTimeout<{ data: CodingAudit[] | null; error: { message: string } | null }>(
    async () => {
      const q = supabase
        .from("nlp_audit_logs")
        .select(
          "id, patient_mrn, raw_text, extraction_mapping, standardized_output, confidence_score, status, created_at, updated_at, approved_by",
        );
      const { data, error } = await (
        which === "open"
          ? q.in("status", ["pending", "needs_review"]).order("created_at", { ascending: false })
          : q.eq("status", "approved").order("updated_at", { ascending: false })
      )
        .order("id", { ascending: false })
        .limit(LIMIT);
      return { data: data as CodingAudit[] | null, error };
    },
    { data: null, error: DATABASE_TIMEOUT },
    10_000,
  );
}

/**
 * The codes read from the text of each admission. A person approves them here; the simulation approves what nobody has
 * reviewed in time, while this screen is open.
 */
export function NlpAuditLogs() {
  const [open, setOpen] = useState<CodingAudit[] | null>(null);
  const [approved, setApproved] = useState<CodingAudit[] | null>(null);
  const [errors, setErrors] = useState<{ open?: string; approved?: string }>({});
  const [admitted, setAdmitted] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<"open" | "approved">("open");
  const [rowId, setRowId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** Rows the simulation has already tried, so that one that fails is not tried again every second. */
  const tried = useRef(new Set<string>());
  const inFlight = useRef(new Set<string>());

  const loadOpen = useCallback(async () => {
    const { data, error } = await readAudits("open");
    const mrns = [...new Set((data ?? []).map((r) => r.patient_mrn).filter(Boolean))];
    // Without the admission times the wait is counted from the row itself.
    const times = mrns.length
      ? await supabase.from("patients").select("mrn, admission_time").in("mrn", mrns)
      : { data: [] };
    setErrors((e) => ({ ...e, open: error?.message }));
    if (!data) return;
    setAdmitted(
      Object.fromEntries(
        (times.data ?? []).flatMap((p) => (p.admission_time ? [[p.mrn, p.admission_time]] : [])),
      ),
    );
    setOpen(data);
  }, []);
  const loadApproved = useCallback(async () => {
    const { data, error } = await readAudits("approved");
    setErrors((e) => ({ ...e, approved: error?.message }));
    if (data) setApproved(data);
  }, []);
  const refresh = () => {
    void loadOpen();
    void loadApproved();
  };

  useEffect(() => {
    void loadOpen();
    void loadApproved();
    const again = () => void loadApproved();
    window.addEventListener("nlp:approved", again);
    const poll = setInterval(again, 20_000);
    return () => {
      window.removeEventListener("nlp:approved", again);
      clearInterval(poll);
    };
  }, [loadOpen, loadApproved]);

  /** Approves every open row of the patient. Rejects when the database refuses. */
  const approve = useCallback(async (row: CodingAudit, by: "human" | "ai") => {
    if (inFlight.current.has(row.patient_mrn)) return;
    inFlight.current.add(row.patient_mrn);
    try {
      await approveMrnCoding(row.patient_mrn, by);
      setOpen((all) => all?.filter((r) => r.patient_mrn !== row.patient_mrn) ?? null);
    } finally {
      inFlight.current.delete(row.patient_mrn);
    }
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      setNow(Date.now());
      for (const row of open ?? []) {
        if (tried.current.has(row.id) || Date.now() < approvalDue(row, admitted[row.patient_mrn]))
          continue;
        tried.current.add(row.id);
        approve(row, "ai").catch((e) =>
          console.error("[NlpAuditLogs] not approved by itself:", row.patient_mrn, e),
        );
      }
    }, 1000);
    return () => clearInterval(id);
  }, [open, admitted, approve]);

  const approveAsPerson = async (row: CodingAudit) => {
    setBusy(row.id);
    try {
      await approve(row, "human");
      toast.success("Approved. The codes appear in the Live Terminology Matrix.");
    } catch (e) {
      toast.error("Approve failed", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const recode = async (row: CodingAudit) => {
    setBusy(row.id);
    try {
      if (await runSixStreamPipeline(row.patient_mrn)) toast.success("Re-coded successfully");
      else toast.warning("Not re-coded: already running, or there is nothing to code.");
      void loadOpen();
    } catch (e) {
      toast.error("Re-code failed", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const rows = tab === "open" ? open : approved;
  const error = errors[tab] ? `Could not read the coding audit: ${errors[tab]}` : null;
  const selected = rows?.find((r) => r.id === rowId);

  const shared: DataTableColumn<CodingAudit>[] = [
    {
      id: "mrn",
      header: "MRN",
      value: (r) => r.patient_mrn,
      cell: (r) => (
        <Link
          to="/patient/$mrn"
          params={{ mrn: r.patient_mrn }}
          className="text-teal hover:underline"
        >
          {r.patient_mrn}
        </Link>
      ),
      hideable: false,
      className: "whitespace-nowrap",
    },
    {
      id: "text",
      header: "Text",
      value: (r) => r.raw_text ?? "Not recorded",
      className: "min-w-56",
    },
    {
      id: "confidence",
      header: "Confidence",
      align: "right",
      value: (r) => r.confidence_score,
      text: confidence,
      cell: confidence,
    },
  ];
  const columns: DataTableColumn<CodingAudit>[] =
    tab === "open"
      ? [
          ...shared,
          {
            id: "status",
            header: "Status",
            value: (r) => (r.status === "needs_review" ? "Needs review" : "Pending"),
            cell: (r) =>
              r.status === "needs_review" ? (
                <StatusBadge status="warning" label="Needs review" />
              ) : (
                "Pending"
              ),
            className: "whitespace-nowrap",
          },
          {
            id: "received",
            header: "Received",
            value: (r) => r.created_at,
            text: (r) => formatDateTime(r.created_at),
            cell: (r) => formatCellTime(r.created_at),
            className: "whitespace-nowrap",
          },
          {
            id: "due",
            header: "Simulation approves",
            cell: (r) => {
              const left = Math.max(0, approvalDue(r, admitted[r.patient_mrn]) - now);
              const seconds = Math.ceil(left / 1000);
              return `in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
            },
            className: "whitespace-nowrap tabular-nums",
          },
        ]
      : [
          ...shared,
          {
            id: "by",
            header: "Approved by",
            value: approvedBy,
            className: "whitespace-nowrap",
          },
          {
            id: "at",
            header: "Approved",
            value: (r) => r.updated_at,
            text: (r) => formatDateTime(r.updated_at),
            cell: (r) => formatCellTime(r.updated_at),
            className: "whitespace-nowrap",
          },
        ];

  return (
    <WorkQueue
      label="Coding audit"
      tabs={[
        { id: "open", label: "To review", count: open?.length ?? null },
        { id: "approved", label: "Approved" },
      ]}
      tab={tab}
      onTab={(id) => {
        setTab(id as typeof tab);
        setRowId(null);
      }}
      note={rows?.length === LIMIT ? `Latest ${LIMIT} only` : undefined}
      detailLabel={selected ? `Coding of ${selected.patient_mrn}` : "Coding"}
      onCloseDetail={() => setRowId(null)}
      detail={
        selected && (
          <CodingPane
            row={selected}
            actions={
              tab === "open" && (
                <>
                  <Button
                    size="sm"
                    disabled={busy === selected.id}
                    onClick={() => void approveAsPerson(selected)}
                  >
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === selected.id}
                    onClick={() => void recode(selected)}
                  >
                    Re-code
                  </Button>
                </>
              )
            }
          />
        )
      }
    >
      {rows && error && (
        <div className="p-2">
          <InlineError message={error} onRetry={refresh} />
        </div>
      )}
      <DataTable
        key={tab}
        id={`coding-audit-${tab}`}
        label={tab === "open" ? "Coding to review" : "Approved coding"}
        columns={columns}
        rows={rows ?? []}
        rowKey={(r) => r.id}
        loading={!rows}
        error={rows ? null : error}
        onRetry={refresh}
        onRowActivate={(r) => setRowId(r.id)}
        selectedKey={rowId}
        filter="Find MRN or text"
        toolbar={
          <>
            <Button size="sm" variant="outline" onClick={refresh}>
              Refresh
            </Button>
            <InfoHint text="The text of every new admission is coded in six parts: complaint and history, past history, medications, allergies, vital signs and laboratory results. The simulation approves a row nobody has reviewed after 3 minutes, or 6 minutes when a code is in no value set." />
          </>
        }
        scrollClassName="max-h-none"
        empty={
          <EmptyState
            className="border-0"
            description={
              tab === "open"
                ? "No coding waits for review. The next admission appears here."
                : "No coding has been approved yet."
            }
          />
        }
      />
    </WorkQueue>
  );
}

const confidence = (r: CodingAudit) =>
  r.confidence_score === null ? "Not recorded" : `${Math.round(r.confidence_score * 100)}%`;
const approvedBy = (r: CodingAudit) =>
  ({ human: "A person", ai: "The simulation" })[(r.approved_by ?? "").toLowerCase()] ??
  r.approved_by ??
  "Not recorded";

function CodingPane({ row, actions }: { row: CodingAudit; actions: React.ReactNode }) {
  return (
    <div>
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">{row.patient_mrn}</h2>
        <p className="break-words text-sm">{row.raw_text ?? "Text not recorded"}</p>
        <p className="text-xs text-ink-2">
          Received {formatDateTime(row.created_at)}, confidence {confidence(row)}
        </p>
        <div className="mt-1.5 flex gap-1.5 empty:hidden">{actions}</div>
      </div>
      {codedParts(row).map((part) => (
        <DetailSection key={part.key} title={part.title}>
          <p className="text-xs">
            {part.toReview ? (
              <span className="font-semibold text-warning">
                {part.status}, a code is in no value set
              </span>
            ) : (
              <span className="text-ink-3">{part.status}</span>
            )}
          </p>
          {part.codes.length === 0 ? (
            <p className="text-ink-3">No codes.</p>
          ) : (
            <ul>
              {part.codes.map((c, i) => (
                <li key={i} className="grid grid-cols-[5.5rem_6.5rem_1fr] gap-x-2 py-0.5">
                  <span className="text-ink-2">{c.system}</span>
                  <span className="break-all tabular-nums">{c.code}</span>
                  <span className="min-w-0 break-words">
                    {c.display}
                    {c.problem && (
                      <span className="block text-xs font-semibold text-warning">{c.problem}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </DetailSection>
      ))}
    </div>
  );
}
