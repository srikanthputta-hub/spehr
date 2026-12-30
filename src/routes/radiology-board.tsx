import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { BoardHeader } from "@/components/BoardShell";
import { EmptyState } from "@/components/common/EmptyState";
import { WorkQueue } from "@/components/common/WorkQueue";
import {
  ImagingPane,
  isCriticalStudy,
  type ImagingOrderRow,
  type ReportDraft,
} from "@/components/diagnostics/ImagingPane";
import {
  QUEUE_HEIGHT,
  byUrgency,
  cappedNote,
  identityColumns,
  nameColumn,
  readLists,
  waitColumn,
  type PatientLookup,
} from "@/components/diagnostics/queue";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { useQueuePatients } from "@/hooks/useQueuePatients";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { useLiveRead, useNow } from "@/hooks/useWorklists";
import { supabase } from "@/integrations/supabase/client";
import { allergyStatus } from "@/lib/allergies";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { formatCellTime, formatDateTime, formatElapsed } from "@/lib/format";
import { showsContrast, statedContrast } from "@/lib/imaging-codes";
import { priorityOf } from "@/lib/order-basket";
import { RAD_STATUSES } from "@/lib/order-status";
import { titleHead } from "@/lib/page-title";
import { reportSigner } from "@/lib/radiology-reports";

type Tab = "read" | "reported" | "critical";
const OPEN_LIMIT = 250;
const DONE_LIMIT = 150;
const NO_DRAFT: ReportDraft = { findings: "", impression: "" };

const orderedAt = (o: ImagingOrderRow) => o.ordered_at ?? o.created_at;

/** The impressions that open_critical_results() takes for critical, besides the studies composed as such. */
const CRITICAL_FILTER = [
  "pending_critical.is.true",
  ...["result", "finding"].map(
    (w) => `and(impression.ilike.*critical ${w}*,impression.not.ilike.*no critical ${w}*)`,
  ),
].join(",");

/** Studies to read longest wait first, so a capped list leaves out the newest; reported ones latest first. */
async function loadStudies(facility: string) {
  const orders = () =>
    supabase.from("radiology_orders").select("*", { count: "exact" }).eq("facility_name", facility);
  const reported = () => orders().in("status", [...RAD_STATUSES.resulted]);
  const latest = (list: ReturnType<typeof reported>) =>
    list
      .order("resulted_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false, nullsFirst: false })
      .limit(DONE_LIMIT);
  const [read, done, critical] = await readLists<ImagingOrderRow>([
    orders()
      .in("status", [...RAD_STATUSES.waiting])
      .order("ordered_at")
      .limit(OPEN_LIMIT),
    latest(reported()),
    latest(reported().or(CRITICAL_FILTER)),
  ]);
  return { read, reported: done, critical };
}

const contrastWord = (o: ImagingOrderRow) => {
  if (!showsContrast(o)) return null;
  const stated = statedContrast(o);
  return stated === null ? "Not stated" : stated ? "With" : "Without";
};

function columns(
  tab: Tab,
  patients: PatientLookup,
  now: number,
): DataTableColumn<ImagingOrderRow>[] {
  const exam: DataTableColumn<ImagingOrderRow> = {
    id: "exam",
    header: "Exam",
    value: (o) => o.exam_type,
    text: (o) => [o.exam_type, o.accession_no].filter(Boolean).join(" "),
    cell: (o) => o.exam_type,
    hideable: false,
    className: "min-w-36 font-semibold text-ink",
  };
  if (tab === "read")
    return [
      waitColumn("Waiting", orderedAt, now, "Ordered"),
      nameColumn<ImagingOrderRow>(patients),
      exam,
      {
        id: "indication",
        header: "Indication",
        value: (o) => o.clinical_indication || "Not recorded",
        className: "min-w-36",
      },
      { id: "contrast", header: "Contrast", value: contrastWord, className: "whitespace-nowrap" },
      ...identityColumns<ImagingOrderRow>(patients),
    ];
  return [
    {
      id: "time",
      header: "Reported",
      value: (o) => o.resulted_at,
      text: (o) => formatDateTime(o.resulted_at, { empty: "Not recorded" }),
      cell: (o) => (o.resulted_at ? formatCellTime(o.resulted_at, now) : "Not recorded"),
      className: "whitespace-nowrap",
    },
    nameColumn<ImagingOrderRow>(patients),
    exam,
    {
      id: "impression",
      header: "Impression",
      value: (o) => o.impression || "Not recorded",
      cell: (o) => (
        <>
          {isCriticalStudy(o) && <strong className="text-critical">CRITICAL </strong>}
          {o.impression || "Not recorded"}
        </>
      ),
      className: "min-w-52",
    },
    {
      id: "reader",
      header: "Read by",
      value: (o) => reportSigner(o.report_text) ?? "Not recorded",
      className: "whitespace-nowrap",
    },
    ...identityColumns<ImagingOrderRow>(patients),
  ];
}

const EMPTY: Record<Tab, [title: string, description: string]> = {
  read: ["Nothing to read", "Every imaging order has its report."],
  reported: ["No reports yet", "No imaging study has been reported."],
  critical: ["No critical reports", "No reported study is marked as critical."],
};
const LIST: Record<Tab, string> = {
  read: "Studies to read",
  reported: "Reported studies",
  critical: "Critical reports",
};

function RadiologyBoard() {
  const { facility } = useFacility();
  const radiologist = useActiveStaff("Rad");
  const { can } = useRolePermissions("Rad");
  const now = useNow();
  const [tab, setTab] = useState<Tab>("read");
  const [modality, setModality] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ReportDraft>>({});
  const [busy, setBusy] = useState(false);
  const { data, error, refresh } = useLiveRead(`rad:${facility}`, () => loadStudies(facility), [
    "radiology_orders",
  ]);

  const list = useMemo(() => {
    const rows = data?.[tab].rows ?? [];
    return tab === "read" ? [...rows].sort(byUrgency(orderedAt)) : rows;
  }, [data, tab]);
  const modalities = [
    ...new Set([...list.map((o) => o.modality ?? ""), modality].filter(Boolean)),
  ].sort();
  const rows = modality ? list.filter((o) => o.modality === modality) : list;
  const read = useQueuePatients(list.map((o) => o.patient_mrn));
  // The first study of the list is open, and the next one when the open one leaves it.
  const selected = rows.find((o) => o.id === selectedId) ?? rows[0];
  const patient = selected && read?.patients.get(selected.patient_mrn);
  const charted = selected && read?.charted?.filter((c) => c.mrn === selected.patient_mrn);

  const sign = async (order: ImagingOrderRow) => {
    const { findings, impression } = drafts[order.id] ?? NO_DRAFT;
    if (!impression.trim()) {
      toast.error("Enter an impression before signing.");
      return;
    }
    setBusy(true);
    try {
      // The scheduled reporting job may have released its own report meanwhile, and a signed report is not overwritten.
      const { data: written, error } = await supabase
        .from("radiology_orders")
        .update({
          status: "Reported",
          impression: impression.trim(),
          report_text: findings.trim() || impression.trim(),
          resulted_at: new Date().toISOString(),
        })
        .eq("id", order.id)
        .in("status", [...RAD_STATUSES.waiting])
        .select("id");
      if (error) throw error;
      if (written.length === 0)
        toast.error("Nothing was signed", {
          description: "This study was reported, cancelled or changed elsewhere.",
        });
      else {
        toast.success(`Report signed: ${order.exam_type}`, { description: "It is on the chart." });
        setDrafts(({ [order.id]: _, ...rest }) => rest);
      }
      await refresh();
    } catch (e) {
      toast.error("The report was not signed", {
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const oldest = rows.reduce(
    (t, o) => Math.min(t, Date.parse(orderedAt(o) ?? "") || Infinity),
    Infinity,
  );
  const [title, description] = EMPTY[tab];
  return (
    <main className="min-h-screen bg-background">
      <BoardHeader title="Radiology" subtitle={`On duty: ${radiologist.name}`} />
      <WorkQueue
        label="Imaging orders"
        wideDetail
        tabs={[
          { id: "read", label: "To read", count: data ? data.read.total : null },
          { id: "reported", label: "Reported", count: data ? data.reported.total : null },
          { id: "critical", label: "Critical", count: data ? data.critical.total : null },
        ]}
        tab={tab}
        onTab={(id) => {
          setTab(id as Tab);
          setSelectedId(null);
        }}
        note={[
          cappedNote(data?.[tab], tab === "read" ? "Longest waiting" : "Latest"),
          tab === "read" && isFinite(oldest) && `Longest wait ${formatElapsed(oldest, now)}`,
        ]
          .filter(Boolean)
          .join(" · ")}
        detailLabel={selected ? `Study: ${selected.exam_type}` : "Study"}
        detail={
          selected && (
            <ImagingPane
              key={selected.id}
              order={selected}
              patient={patient}
              allergies={patient ? allergyStatus(patient, charted ?? null) : null}
              draft={drafts[selected.id] ?? NO_DRAFT}
              now={now}
              busy={busy}
              canSign={can("btn_submit_radiology_report")}
              onDraft={(draft) => setDrafts((d) => ({ ...d, [selected.id]: draft }))}
              onSign={() => void sign(selected)}
            />
          )
        }
      >
        <DataTable
          key={tab}
          id={`radiology-${tab}`}
          label={LIST[tab]}
          columns={columns(tab, read?.patients, now)}
          rows={rows}
          rowKey={(o) => o.id}
          loading={!data && !error}
          error={error ? `Could not load the imaging orders: ${error}` : null}
          onRetry={() => void refresh()}
          filter="Find patient, MRN or exam"
          toolbar={
            <select
              aria-label="Modality"
              value={modality}
              onChange={(e) => setModality(e.target.value)}
              className="h-7 rounded-md border border-input bg-surface px-1.5 text-xs text-ink"
            >
              <option value="">All modalities</option>
              {modalities.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          }
          csvName={`radiology-${tab}`}
          onRowActivate={(o) => setSelectedId(o.id)}
          selectedKey={selected?.id}
          severity={(o) =>
            (tab === "read" ? priorityOf(o.priority) === "STAT" : isCriticalStudy(o))
              ? "critical"
              : "none"
          }
          scrollClassName={QUEUE_HEIGHT}
          empty={
            modality ? (
              <EmptyState title={title} description={`No ${modality} study in this list.`} />
            ) : (
              <EmptyState title={title} description={description} />
            )
          }
        />
      </WorkQueue>
    </main>
  );
}

export const Route = createFileRoute("/radiology-board")({
  head: titleHead("Radiology"),
  component: RadiologyBoard,
});
