import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { BoardHeader } from "@/components/BoardShell";
import { EmptyState } from "@/components/common/EmptyState";
import { WorkQueue } from "@/components/common/WorkQueue";
import {
  hasCritical,
  resultComponents,
  resultLine,
  type LabOrderRow,
} from "@/components/diagnostics/lab-results";
import { LabPane, type LabDraft } from "@/components/diagnostics/LabPane";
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
import type { Database } from "@/integrations/supabase/types";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { formatCellTime, formatDateTime, formatElapsed } from "@/lib/format";
import { labLoincFor } from "@/lib/lab-loinc-map";
import {
  canSimulate,
  labSummary,
  releaseProblem,
  simulateLab,
  type LabValue,
} from "@/lib/lab-samples";
import { defaultSpecimen, priorityOf } from "@/lib/order-basket";
import { LAB_STATUSES } from "@/lib/order-status";
import { titleHead } from "@/lib/page-title";

type Tab = "collect" | "process" | "verify" | "resulted" | "critical";
const OPEN_LIMIT = 250;
const DONE_LIMIT = 150;

const orderedAt = (o: LabOrderRow) => o.created_at;
const collectedAt = (o: LabOrderRow) => o.collected_at ?? o.created_at;

/** Open orders longest wait first, so a capped list leaves out the newest; released ones latest first. */
async function loadLab(facility: string) {
  const orders = () =>
    supabase.from("lab_orders").select("*", { count: "exact" }).eq("facility_name", facility);
  const open = (statuses: readonly string[]) =>
    orders()
      .in("status", [...statuses])
      .order("created_at")
      .limit(OPEN_LIMIT);
  const resulted = () => orders().in("status", [...LAB_STATUSES.resulted]);
  const latest = (list: ReturnType<typeof resulted>) =>
    list
      .order("resulted_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false, nullsFirst: false })
      .limit(DONE_LIMIT);
  const [waiting, active, done, critical] = await readLists<LabOrderRow>([
    open(LAB_STATUSES.waiting),
    open(LAB_STATUSES.active),
    latest(resulted()),
    latest(
      resulted().or(
        String.raw`result_value.ilike."%[CRITICAL]%",results_data.cs."[{\"flag\":\"CRITICAL\"}]"`,
      ),
    ),
  ]);
  return { waiting, active, done, critical };
}

const testColumn: DataTableColumn<LabOrderRow> = {
  id: "test",
  header: "Test",
  value: (o) => o.test_type,
  // The LOINC code is in the pane; a search for it still finds the row.
  text: (o) => [o.test_type, labLoincFor(o)?.code].filter(Boolean).join(" "),
  cell: (o) => o.test_type,
  hideable: false,
  className: "font-semibold text-ink sm:min-w-36",
};
const orderedBy: DataTableColumn<LabOrderRow> = {
  id: "by",
  header: "Ordered by",
  value: (o) => o.requested_by || "Not recorded",
  className: "whitespace-nowrap",
};

function openColumns(
  tab: "collect" | "process" | "verify",
  patients: PatientLookup,
  drafts: Record<string, LabDraft>,
  now: number,
): DataTableColumn<LabOrderRow>[] {
  const sexOf = (o: LabOrderRow) => patients?.get(o.patient_mrn)?.gender;
  const drafted = (o: LabOrderRow) =>
    resultLine(resultComponents({ ...o, results_data: drafts[o.id]?.values }, sexOf(o)));
  return [
    tab === "collect"
      ? waitColumn("Waiting", orderedAt, now, "Ordered")
      : waitColumn("In process", collectedAt, now, "Collected or ordered"),
    nameColumn<LabOrderRow>(patients),
    testColumn,
    tab === "verify"
      ? {
          id: "result",
          header: "Result to verify",
          value: drafted,
          className: "min-w-48 font-semibold text-ink",
        }
      : tab === "process"
        ? {
            id: "progress",
            header: "Result",
            value: (o) =>
              !canSimulate(o)
                ? "Waits for the laboratory"
                : drafts[o.id]?.values.some((v) => v.value)
                  ? "Being entered"
                  : "Not entered",
          }
        : {
            id: "specimen",
            header: "Specimen",
            value: (o) => o.specimen || `${defaultSpecimen(o.test_type)}, usually`,
            className: "whitespace-nowrap",
          },
    ...identityColumns<LabOrderRow>(patients),
    orderedBy,
  ];
}

function resultedColumns(patients: PatientLookup, now: number): DataTableColumn<LabOrderRow>[] {
  const components = (o: LabOrderRow) => resultComponents(o, patients?.get(o.patient_mrn)?.gender);
  return [
    {
      id: "time",
      header: "Resulted",
      value: (o) => o.resulted_at,
      text: (o) => formatDateTime(o.resulted_at, { empty: "Not recorded" }),
      cell: (o) => (o.resulted_at ? formatCellTime(o.resulted_at, now) : "Not recorded"),
      className: "whitespace-nowrap",
    },
    nameColumn<LabOrderRow>(patients),
    testColumn,
    {
      id: "result",
      header: "Result",
      value: (o) => resultLine(components(o)),
      cell: (o) => {
        const c = components(o);
        return (
          <span
            className={
              hasCritical(c)
                ? "font-bold text-critical"
                : c.some((x) => x.flag)
                  ? "font-semibold text-warning"
                  : "text-ink"
            }
          >
            {resultLine(c)}
          </span>
        );
      },
      className: "min-w-48",
    },
    {
      id: "range",
      header: "Reference",
      value: (o) => {
        const c = components(o);
        return c.length === 1 ? c[0].ref || "Not given" : c.length ? "By component" : null;
      },
      className: "whitespace-nowrap",
    },
    ...identityColumns<LabOrderRow>(patients),
    orderedBy,
  ];
}

const EMPTY: Record<Tab, [title: string, description: string]> = {
  collect: ["Nothing to collect", "Every ordered test has its specimen."],
  process: ["Nothing in process", "No collected specimen waits for a result."],
  verify: [
    "Nothing to verify",
    "A result entered here waits in this list until it is released. It is lost when the page is left.",
  ],
  resulted: ["No results yet", "No laboratory result has been released."],
  critical: ["No critical results", "No released result is marked as critical."],
};

function LabBoard() {
  const { facility } = useFacility();
  const tech = useActiveStaff("Lab");
  // The permission table calls the laboratory technician "CLT".
  const { can } = useRolePermissions("CLT");
  const now = useNow();
  const [tab, setTab] = useState<Tab>("collect");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, LabDraft>>({});
  const [busy, setBusy] = useState(false);
  const { data, error, refresh } = useLiveRead(`lab:${facility}`, () => loadLab(facility), [
    "lab_orders",
  ]);

  const lists = useMemo(() => {
    const active = [...(data?.active.rows ?? [])].sort(byUrgency(collectedAt));
    return {
      collect: [...(data?.waiting.rows ?? [])].sort(byUrgency(orderedAt)),
      process: active.filter((o) => !drafts[o.id]?.ready),
      verify: active.filter((o) => drafts[o.id]?.ready),
      resulted: data?.done.rows ?? [],
      critical: data?.critical.rows ?? [],
    };
  }, [data, drafts]);
  const rows = lists[tab];
  const patients = useQueuePatients(rows.map((o) => o.patient_mrn))?.patients;
  // The first order of the list is open, and the next one when the open one leaves it.
  const selected = rows.find((o) => o.id === selectedId) ?? rows[0];
  const open = (to: Tab, id: string | null = null) => {
    setTab(to);
    setSelectedId(id);
  };
  const keep = (id: string, draft: LabDraft | null) =>
    setDrafts(({ [id]: _, ...rest }) => (draft ? { ...rest, [id]: draft } : rest));

  // The specimen is taken: the order moves to Processing, and only then can it be resulted. A collection time that is
  // already on the order (automation stamps it before the status) is kept.
  const collect = async (order: LabOrderRow) => {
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
    if (error) toast.error("Could not record the collection", { description: error.message });
    else if (!data?.length)
      toast.error("This order was changed by someone else", {
        description: "Nothing was written. The list has been read again.",
      });
    else toast.success(`Specimen collected: ${order.test_type}`);
    await refresh();
  };

  const simulate = async (order: LabOrderRow) => {
    const { data: patient } = await supabase
      .from("patients")
      .select("gender, diagnosis")
      .eq("mrn", order.patient_mrn)
      .maybeSingle();
    const values = simulateLab(order, {
      diagnosis: order.clinical_condition || patient?.diagnosis,
      sex: patient?.gender,
    });
    if (!values) {
      toast.error(`${order.test_type} cannot be simulated`, {
        description: "Nothing was entered.",
      });
      return;
    }
    keep(order.id, { values, ready: true });
    open("verify", order.id);
  };

  const release = async (order: LabOrderRow) => {
    const entered = drafts[order.id]?.values;
    const problem = releaseProblem(order, entered);
    if (problem) {
      toast.error("The result cannot be released", { description: problem });
      return;
    }
    const values = entered as LabValue[];
    // sweep_stalled_clinical_orders() reports an order that has been in process too long by itself. Only an order that
    // is still in process is written, and the number of rows tells which of the two came first. The collection time was
    // recorded when the specimen was taken and is not written here.
    const { data: written, error } = await supabase
      .from("lab_orders")
      .update({
        status: "Reported",
        results_data:
          values as unknown as Database["public"]["Tables"]["lab_orders"]["Update"]["results_data"],
        result_value: labSummary(values),
        resulted_at: new Date().toISOString(),
      })
      .eq("id", order.id)
      .in("status", [...LAB_STATUSES.active])
      .select("id");
    if (error) {
      toast.error("The result was not released", { description: error.message });
      return;
    }
    if (!written?.length) {
      toast.error("Nothing was released", {
        description:
          "This order is no longer in process: it was resulted, cancelled or changed elsewhere.",
      });
      await refresh();
      return;
    }
    keep(order.id, null);
    const { error: unread } = await supabase
      .from("patients")
      .update({ unread_labs_alert: true })
      .eq("mrn", order.patient_mrn);
    if (unread)
      toast.warning(`Result released: ${order.test_type}`, {
        description: `The nursing board could not be marked, so tell the nurse. ${unread.message}`,
      });
    else
      toast.success(`Result released: ${order.test_type}`, {
        description: "It is on the chart, and marked as new on the nursing board.",
      });
    await refresh();
  };

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      toast.error("That did not work", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(false);
    }
  };

  const done = tab === "resulted" || tab === "critical";
  const oldest = rows.reduce(
    (t, o) => Math.min(t, Date.parse(orderedAt(o) ?? "") || Infinity),
    Infinity,
  );
  const note = done
    ? cappedNote(tab === "resulted" ? data?.done : data?.critical, "Latest")
    : [
        cappedNote(tab === "collect" ? data?.waiting : data?.active, "Longest waiting"),
        isFinite(oldest) && `Oldest order ${formatElapsed(oldest, now)}`,
      ]
        .filter(Boolean)
        .join(" · ");
  const [title, description] = EMPTY[tab];
  return (
    <main className="min-h-screen bg-background">
      <BoardHeader title="Laboratory" subtitle={`On duty: ${tech.name}`} />
      <WorkQueue
        label="Laboratory orders"
        tabs={[
          { id: "collect", label: "To collect", count: data ? data.waiting.total : null },
          {
            id: "process",
            label: "In process",
            count: data ? data.active.total - lists.verify.length : null,
          },
          { id: "verify", label: "To verify", count: data ? lists.verify.length : null },
          { id: "resulted", label: "Resulted", count: data ? data.done.total : null },
          { id: "critical", label: "Critical", count: data ? data.critical.total : null },
        ]}
        tab={tab}
        onTab={(id) => open(id as Tab)}
        note={note}
        detailLabel={selected ? `Order: ${selected.test_type}` : "Order"}
        detail={
          selected && (
            <LabPane
              key={selected.id}
              order={selected}
              patient={patients?.get(selected.patient_mrn)}
              draft={drafts[selected.id]}
              others={lists.collect.filter(
                (o) => o.patient_mrn === selected.patient_mrn && o.id !== selected.id,
              )}
              now={now}
              busy={busy}
              can={{ run: can("btn_run_lab_sample"), release: can("btn_submit_report") }}
              onCollect={() => void act(() => collect(selected))}
              onSimulate={() => void act(() => simulate(selected))}
              onRelease={() => void act(() => release(selected))}
              onDraft={(draft) => {
                keep(selected.id, draft);
                if (draft.ready !== (tab === "verify"))
                  open(draft.ready ? "verify" : "process", selected.id);
              }}
            />
          )
        }
      >
        <DataTable
          key={tab}
          id={`lab-${tab}`}
          label={
            {
              collect: "Specimens to collect",
              process: "Tests in process",
              verify: "Results to verify",
              resulted: "Released results",
              critical: "Critical results",
            }[tab]
          }
          columns={
            tab === "resulted" || tab === "critical"
              ? resultedColumns(patients, now)
              : openColumns(tab, patients, drafts, now)
          }
          rows={rows}
          rowKey={(o) => o.id}
          loading={!data && !error}
          error={error ? `Could not load the laboratory orders: ${error}` : null}
          onRetry={() => void refresh()}
          filter="Find patient, MRN or test"
          csvName={`laboratory-${tab}`}
          onRowActivate={(o) => setSelectedId(o.id)}
          selectedKey={selected?.id}
          severity={(o) => {
            const result = done ? o : { ...o, results_data: drafts[o.id]?.values };
            const alarming = tab === "verify" || done ? resultComponents(result, null) : [];
            return hasCritical(alarming) || (!done && priorityOf(o.priority) === "STAT")
              ? "critical"
              : "none";
          }}
          scrollClassName={QUEUE_HEIGHT}
          empty={<EmptyState title={title} description={description} />}
        />
      </WorkQueue>
    </main>
  );
}

export const Route = createFileRoute("/lab-board")({
  head: titleHead("Laboratory"),
  component: LabBoard,
});
