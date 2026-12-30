import type { ReactNode } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { BoardHeader } from "@/components/BoardShell";
import { LoadingValue } from "@/components/common/LoadingSkeleton";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { useLiveRead, useNow, useOpenCriticals } from "@/hooks/useWorklists";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { staffForFacility, useFacility, type StaffRole } from "@/lib/facility-context";
import { formatDateTime, formatElapsed } from "@/lib/format";
import { LAB_STATUSES, MED_STATUSES, RAD_STATUSES } from "@/lib/order-status";
import { titleHead } from "@/lib/page-title";
import { utcDayRange } from "@/lib/utc-day";
import type { CriticalResult } from "@/lib/worklists";

export const Route = createFileRoute("/ancillary-services")({
  head: titleHead("Ancillary Services"),
  component: AncillaryServices,
});

interface Load {
  waiting: number;
  /** When the order that waits longest was placed; null when none waits. */
  oldest: string | null;
  /** Null where the orders do not say it. */
  inProcess: number | null;
  onHold: number;
  doneToday: number;
}

interface Department {
  name: string;
  to: "/pharmacy-queue" | "/lab-board" | "/radiology-board";
  staff: StaffRole;
  /** What waits, and what counts as done. */
  waits: string;
  done: string;
  criticals?: CriticalResult["result_kind"];
  table: "medication_orders" | "lab_orders" | "radiology_orders";
  placedAt: "created_at" | "ordered_at";
  doneAt: "administered_at" | "resulted_at";
  statuses: {
    waiting: readonly string[];
    inProcess?: readonly string[];
    onHold?: readonly string[];
    done: readonly string[];
  };
}

const DEPARTMENTS: Department[] = [
  {
    name: "Pharmacy",
    to: "/pharmacy-queue",
    staff: "PharmD",
    waits: "to verify",
    done: "given",
    table: "medication_orders",
    placedAt: "created_at",
    doneAt: "administered_at",
    statuses: {
      waiting: MED_STATUSES.waiting,
      inProcess: [...MED_STATUSES.approved, ...MED_STATUSES.dispensed],
      onHold: MED_STATUSES.held,
      done: MED_STATUSES.given,
    },
  },
  {
    name: "Laboratory",
    to: "/lab-board",
    staff: "Lab",
    waits: "to collect",
    done: "resulted",
    criticals: "lab",
    table: "lab_orders",
    placedAt: "created_at",
    doneAt: "resulted_at",
    statuses: {
      waiting: LAB_STATUSES.waiting,
      inProcess: LAB_STATUSES.active,
      done: LAB_STATUSES.resulted,
    },
  },
  {
    name: "Radiology",
    to: "/radiology-board",
    staff: "Rad",
    waits: "to read",
    done: "reported",
    criticals: "imaging",
    table: "radiology_orders",
    placedAt: "ordered_at",
    doneAt: "resulted_at",
    statuses: { waiting: RAD_STATUSES.waiting, done: RAD_STATUSES.resulted },
  },
];

/** The numbers of one department, or null when any of them could not be read: that is not zero. */
async function loadDepartment(d: Department, facility: string): Promise<Load | null> {
  // The three tables have different columns, so the client's type for one of them does not fit the next.
  const orders = (columns: string, head: boolean, statuses: readonly string[]) =>
    supabase
      .from(d.table as "lab_orders")
      .select(columns, { count: "exact", head })
      .eq("facility_name", facility)
      .in("status", [...statuses]);
  const today = utcDayRange(new Date());
  const count = (statuses: readonly string[] | undefined) =>
    statuses ? orders("id", true, statuses) : { count: 0, error: null };
  const [waiting, inProcess, onHold, done] = await Promise.all([
    orders(d.placedAt, false, d.statuses.waiting)
      .order(d.placedAt as "created_at", { ascending: true })
      .limit(1),
    count(d.statuses.inProcess),
    count(d.statuses.onHold),
    orders("id", true, d.statuses.done)
      .gte(d.doneAt as "resulted_at", today.start)
      .lt(d.doneAt as "resulted_at", today.end),
  ]);
  if (waiting.error || inProcess.error || onHold.error || done.error) return null;
  const first = (waiting.data as unknown as Record<string, string>[])[0];
  return {
    waiting: waiting.count ?? 0,
    oldest: first?.[d.placedAt] ?? null,
    inProcess: d.statuses.inProcess ? (inProcess.count ?? 0) : null,
    onHold: onHold.count ?? 0,
    doneToday: done.count ?? 0,
  };
}

async function loadAll(facility: string): Promise<(Load | null)[]> {
  const all = await fetchWithTimeout(
    () => Promise.all(DEPARTMENTS.map((d) => loadDepartment(d, facility))),
    null,
  );
  if (!all) throw new Error(DATABASE_TIMEOUT.message);
  return all;
}

function AncillaryServices() {
  const { facility } = useFacility();
  const navigate = useNavigate();
  const now = useNow();
  const { data, error, refresh } = useLiveRead(`ancillary:${facility}`, () => loadAll(facility), [
    "medication_orders",
    "lab_orders",
    "radiology_orders",
  ]);
  const criticals = useOpenCriticals(facility);

  // Numbers of a read that has failed since are old, so they are not shown as today's.
  const loadOf = (d: Department) => (error ? null : data?.[DEPARTMENTS.indexOf(d)]);
  const number = (d: Department, show: (l: Load) => ReactNode) => {
    const load = loadOf(d);
    return (
      <LoadingValue loading={load === undefined && !error} failed={load === null}>
        {load && show(load)}
      </LoadingValue>
    );
  };

  const attention = (d: Department) => {
    if (d.criticals) {
      const open = criticals.data?.filter((c) => c.result_kind === d.criticals).length;
      if (criticals.error)
        return <span className="text-warning">Critical results could not be read</span>;
      if (open === undefined) return "Loading…";
      return open > 0 ? (
        <Link
          to="/worklists"
          search={{ tab: "critical" }}
          className="font-semibold text-critical hover:underline"
        >
          {open} critical not acknowledged
        </Link>
      ) : (
        "None"
      );
    }
    return number(d, (l) =>
      l.onHold > 0 ? (
        <span className="font-semibold text-critical">{l.onHold} on hold for safety review</span>
      ) : (
        "None"
      ),
    );
  };

  const columns: DataTableColumn<Department>[] = [
    {
      id: "department",
      header: "Department",
      value: (d) => d.name,
      cell: (d) => (
        <Link to={d.to} className="font-semibold text-teal hover:underline">
          {d.name}
        </Link>
      ),
      hideable: false,
      className: "whitespace-nowrap",
    },
    {
      id: "waiting",
      header: "Waiting",
      value: (d) => loadOf(d)?.waiting,
      cell: (d) =>
        number(d, (l) => (
          <>
            <span className="font-semibold text-ink">{l.waiting}</span> {d.waits}
          </>
        )),
      className: "whitespace-nowrap",
    },
    {
      id: "oldest",
      header: "Oldest wait",
      value: (d) => loadOf(d)?.oldest,
      cell: (d) =>
        number(d, (l) =>
          l.oldest ? (
            <span title={`Ordered ${formatDateTime(l.oldest)}`}>
              {formatElapsed(l.oldest, now)}
            </span>
          ) : (
            "None waiting"
          ),
        ),
      className: "whitespace-nowrap",
    },
    {
      id: "process",
      header: "In process",
      value: (d) => loadOf(d)?.inProcess,
      cell: (d) => number(d, (l) => l.inProcess ?? "Not recorded"),
      className: "whitespace-nowrap",
    },
    { id: "attention", header: "Needs attention", cell: attention },
    {
      id: "done",
      header: "Completed today",
      value: (d) => loadOf(d)?.doneToday,
      cell: (d) => number(d, (l) => `${l.doneToday} ${d.done}`),
      className: "whitespace-nowrap",
    },
    {
      id: "staff",
      header: "On duty",
      value: (d) => staffForFacility(facility, d.staff).name,
      className: "whitespace-nowrap",
    },
  ];

  return (
    <main className="min-h-screen bg-background">
      <BoardHeader title="Ancillary services" subtitle={facility} />
      <DataTable
        id="ancillary"
        label="Departments"
        columns={columns}
        rows={DEPARTMENTS}
        rowKey={(d) => d.to}
        error={error ? `Could not read the departments: ${error}` : null}
        onRetry={() => void refresh()}
        onRowActivate={(d) => void navigate({ to: d.to })}
        empty={null}
      />
    </main>
  );
}
