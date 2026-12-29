import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { BoardHeader } from "@/components/BoardShell";
import { EmptyState } from "@/components/common/EmptyState";
import { WorkQueue } from "@/components/common/WorkQueue";
import {
  OrderPane,
  RejectDialog,
  doseText,
  type HeldAlert,
  type QueueOrder,
} from "@/components/pharmacy/OrderPane";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { supabase } from "@/integrations/supabase/client";
import { allergyStatus, type AllergyStatus, type ChartedAllergy } from "@/lib/allergies";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { formatCellTime, formatDateTime, formatElapsed } from "@/lib/format";
import { MED_STATUSES, canVerify, medOrderState, medStatusLabel } from "@/lib/order-status";
import { titleHead } from "@/lib/page-title";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import {
  OrderMovedOn,
  approveOrder,
  heldReason,
  orderDrug,
  orderMrn,
  rejectOrder,
  type ReviewOutcome,
} from "@/lib/pharmacy-review";
import { cn } from "@/lib/utils";

/** Orders shown for review: those that wait for verification, and those a safety alert holds. */
const REVIEW_STATUSES = [...MED_STATUSES.waiting, ...MED_STATUSES.held];
const DONE = {
  given: [...MED_STATUSES.dispensed, ...MED_STATUSES.given],
  rejected: [...MED_STATUSES.rejected],
};
type DoneTab = keyof typeof DONE;
type Tab = "verify" | "held" | DoneTab;
const isDone = (tab: Tab): tab is DoneTab => tab === "given" || tab === "rejected";
const DONE_LIMIT = 150;

interface QueuePatient {
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  age: number | null;
  gender: string | null;
  room: string | null;
  allergies: string | null;
  environmental_allergies: string | null;
}

interface ReviewRow {
  order: QueueOrder;
  patient: QueuePatient | undefined;
  /** Null until they have been read, or when they could not be. */
  allergies: AllergyStatus | null;
  alert: HeldAlert | undefined;
  urgent: boolean;
}

interface DoneRow {
  id: string;
  mrn: string | null;
  patient_mrn: string | null;
  patient_name: string | null;
  drug_name: string | null;
  medication_name: string | null;
  dose: string | null;
  route: string | null;
  frequency: string | null;
  status: string | null;
  updated_at: string | null;
  administered_at: string | null;
  created_at: string | null;
  facility_name: string | null;
  verified_by: string | null;
}

const HOME = "Memorial Hospital";
const urgent = (o: QueueOrder) => /\b(stat|now)\b/i.test(o.frequency ?? "");
const wait = (o: QueueOrder) => Date.parse(o.created_at ?? "") || 0;

/** The names, beds and allergies behind the listed orders. A failed read of the allergies stays unknown. */
function useQueuePatients(mrns: string[]) {
  const [read, setRead] = useState<{
    patients: Map<string, QueuePatient>;
    charted: (ChartedAllergy & { mrn: string | null })[] | null;
  } | null>(null);
  const key = [...new Set(mrns)].sort().join(",");
  useEffect(() => {
    if (!key) return;
    let current = true;
    const list = key.split(",");
    void Promise.all([
      supabase
        .from("patients")
        .select("mrn, first_name, last_name, age, gender, room, allergies, environmental_allergies")
        .in("mrn", list),
      supabase
        .from("allergies")
        .select("mrn, substance, reaction")
        .eq("status", "active")
        .in("mrn", list),
    ]).then(([p, a]) => {
      if (current && !p.error)
        setRead({
          patients: new Map((p.data ?? []).map((r) => [r.mrn, r])),
          charted: a.error ? null : a.data,
        });
    });
    return () => {
      current = false;
    };
  }, [key]);
  return read;
}

const patientColumns = <T,>(
  of: (row: T) => { name: string; mrn: string | null; ageSex?: string; bed?: string | null },
): DataTableColumn<T>[] => [
  {
    id: "patient",
    header: "Patient",
    value: (r) => of(r).name,
    hideable: false,
    className: "whitespace-nowrap font-semibold text-ink",
  },
  { id: "mrn", header: "MRN", value: (r) => of(r).mrn, className: "whitespace-nowrap" },
];

function reviewColumns(now: number, held: boolean): DataTableColumn<ReviewRow>[] {
  return [
    {
      id: "wait",
      header: "Waiting",
      value: (r) => -wait(r.order),
      text: (r) => formatElapsed(r.order.created_at, now),
      cell: (r) => (
        <span title={`Ordered ${formatDateTime(r.order.created_at)}`}>
          {formatElapsed(r.order.created_at, now)}
          {r.urgent && <strong className="ml-1.5 text-critical">STAT</strong>}
        </span>
      ),
      className: "whitespace-nowrap",
    },
    ...patientColumns<ReviewRow>((r) => ({
      name: r.patient ? listName(r.patient) : "—",
      mrn: orderMrn(r.order),
    })),
    {
      id: "agesex",
      header: "Age, sex",
      value: (r) => (r.patient ? bannerAgeSex(r.patient.age, r.patient.gender) : null),
      className: "whitespace-nowrap",
    },
    { id: "bed", header: "Bed", value: (r) => r.patient?.room, className: "whitespace-nowrap" },
    {
      id: "order",
      header: "Medication",
      value: (r) => `${orderDrug(r.order)} ${doseText(r.order)}`,
      cell: (r) => (
        <>
          <span className="font-semibold text-ink">{orderDrug(r.order)}</span> {doseText(r.order)}
        </>
      ),
      hideable: false,
      className: "min-w-52",
    },
    held
      ? {
          id: "reason",
          header: "Held because",
          value: (r) => (r.alert ? heldReason(r.alert) : "Reason not recorded"),
          className: "min-w-52 font-semibold text-critical",
        }
      : {
          id: "allergies",
          header: "Allergies",
          value: (r) => r.allergies?.text ?? "Not confirmed",
          cell: (r) => (
            <span
              title={r.allergies?.text}
              className={cn(
                "block max-w-44 truncate",
                r.allergies?.state === "recorded"
                  ? "font-semibold text-critical"
                  : r.allergies?.state !== "none" && "text-warning",
              )}
            >
              {r.allergies?.text ?? "Not confirmed"}
            </span>
          ),
        },
    {
      id: "prescriber",
      header: "Prescriber",
      value: (r) => r.order.ordering_physician ?? "Not recorded",
      className: "whitespace-nowrap",
    },
  ];
}

const DONE_COLUMNS = (now: number): DataTableColumn<DoneRow>[] => [
  {
    id: "time",
    header: "Time",
    value: (m) => m.updated_at ?? m.administered_at ?? m.created_at,
    text: (m) => formatDateTime(m.updated_at ?? m.administered_at ?? m.created_at),
    cell: (m) => formatCellTime(m.updated_at ?? m.administered_at ?? m.created_at, now),
    className: "whitespace-nowrap",
  },
  ...patientColumns<DoneRow>((m) => ({ name: m.patient_name || "—", mrn: orderMrn(m) })),
  {
    id: "order",
    header: "Medication",
    value: (m) => `${orderDrug(m)} ${doseText(m)}`,
    hideable: false,
    className: "min-w-52",
  },
  { id: "status", header: "Status", value: (m) => medStatusLabel(m.status) },
  { id: "pharmacist", header: "Verified by", value: (m) => m.verified_by ?? "Not recorded" },
];

function PharmacyQueue() {
  const { facility } = useFacility();
  const pharm = useActiveStaff("PharmD");
  const { can } = useRolePermissions("PharmD");
  const [tab, setTab] = useState<Tab>("verify");
  const [orders, setOrders] = useState<QueueOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [heldAlerts, setHeldAlerts] = useState<HeldAlert[]>([]);
  const [acting, setActing] = useState(false);
  const [rejecting, setRejecting] = useState<{ order: QueueOrder; name: string | null } | null>(
    null,
  );
  const [counts, setCounts] = useState<Record<DoneTab, number | null>>({
    given: null,
    rejected: null,
  });
  const [done, setDone] = useState<{ of: string; rows: DoneRow[]; error: string | null } | null>(
    null,
  );
  const [now, setNow] = useState(() => Date.now());

  // Orders that wait for verification, and those on hold, longest wait first: if there are more than the limit, it is
  // the newest that are left out.
  useEffect(() => {
    let active = true;
    setLoading(true);
    void fetchWithTimeout(
      async () => {
        const res = await supabase
          .from("medication_orders")
          .select(
            "id, mrn, patient_mrn, drug_name, medication_name, dose, route, frequency, status, facility_name, created_at, ordering_physician, indication, duration",
          )
          .eq("facility_name", facility)
          .in("status", REVIEW_STATUSES)
          .order("created_at", { ascending: true })
          .limit(200);
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    ).then(({ data, error }) => {
      if (!active) return;
      setError(error ? error.message : null);
      if (!error) setOrders((data ?? []) as QueueOrder[]);
      setLoading(false);
    });
    const channel = supabase
      .channel("pharmacy-orders")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "medication_orders" },
        (payload) => {
          const row = payload.new as QueueOrder;
          const id = row?.id ?? (payload.old as QueueOrder | undefined)?.id;
          if (!id) return;
          setOrders((prev) => {
            const without = prev.filter((o) => o.id !== id);
            const state = medOrderState(row?.status);
            return payload.eventType !== "DELETE" &&
              (state === "waiting" || state === "held") &&
              (row.facility_name ?? HOME) === facility
              ? [...without, row]
              : without;
          });
        },
      )
      .subscribe();
    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [facility, attempt]);

  const visible = useMemo(
    () => orders.filter((o) => (o.facility_name ?? HOME) === facility),
    [orders, facility],
  );
  const heldKey = visible
    .filter((o) => medOrderState(o.status) === "held")
    .map((o) => o.id)
    .sort()
    .join(",");

  useEffect(() => {
    if (!heldKey) {
      setHeldAlerts([]);
      return;
    }
    let active = true;
    const load = async () => {
      const { data } = await supabase
        .from("clinical_safety_alerts")
        .select(
          "id, kind, medication_order_id, auto_resolve_at, risk_score, created_at, drug, drug_b, allergy_name, family, severity",
        )
        .eq("status", "Pending Review")
        .in("medication_order_id", heldKey.split(","));
      if (active) setHeldAlerts(data ?? []);
    };
    void load();
    const channel = supabase
      .channel(`pharmacy-held-alerts-${heldKey}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "clinical_safety_alerts" },
        () => void load(),
      )
      .subscribe();
    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [heldKey]);

  // The waits are in minutes; only a held order counts seconds, to its automatic decision.
  const ticking = heldAlerts.length > 0;
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ticking ? 1000 : 30_000);
    return () => clearInterval(id);
  }, [ticking]);

  // Finished orders: exact counts for the tabs, and the latest rows of the tab that is open.
  useEffect(() => {
    let active = true;
    const load = async () => {
      const count = async (group: DoneTab) => {
        const res = await supabase
          .from("medication_orders")
          .select("id", { count: "exact", head: true })
          .eq("facility_name", facility)
          .in("status", DONE[group]);
        return res.error ? null : res.count;
      };
      const [given, rejected] = await Promise.all([count("given"), count("rejected")]);
      if (active) setCounts({ given, rejected });
      if (!isDone(tab)) return;
      const { data, error } = await supabase
        .from("medication_orders")
        .select(
          "id, mrn, patient_mrn, patient_name, drug_name, medication_name, dose, route, frequency, status, updated_at, administered_at, created_at, facility_name, verified_by",
        )
        .eq("facility_name", facility)
        .in("status", DONE[tab])
        .order("updated_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false, nullsFirst: false })
        .limit(DONE_LIMIT);
      if (active)
        setDone({ of: `${facility}:${tab}`, rows: data ?? [], error: error?.message ?? null });
    };
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const channel = supabase
      .channel(`pharmacy-finished-${facility}-${tab}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "medication_orders" }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => void load(), 1000);
      })
      .subscribe();
    return () => {
      active = false;
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [facility, tab, attempt]);

  const read = useQueuePatients(visible.map((o) => orderMrn(o)).filter((m): m is string => !!m));
  const rows = useMemo(() => {
    const alertOf = new Map(heldAlerts.map((a) => [a.medication_order_id, a]));
    return visible
      .map((order): ReviewRow => {
        const mrn = orderMrn(order);
        const patient = mrn ? read?.patients.get(mrn) : undefined;
        return {
          order,
          patient,
          allergies: patient
            ? allergyStatus(patient, read!.charted?.filter((c) => c.mrn === mrn) ?? null)
            : null,
          alert: alertOf.get(order.id),
          urgent: urgent(order),
        };
      })
      .sort((a, b) => Number(b.urgent) - Number(a.urgent) || wait(a.order) - wait(b.order));
  }, [visible, heldAlerts, read]);
  const waiting = rows.filter((r) => canVerify(r.order.status));
  const held = rows.filter((r) => medOrderState(r.order.status) === "held");
  const shown = tab === "held" ? held : waiting;

  // Start with the first order of the list, and move on when the selected one leaves it.
  const selected = isDone(tab)
    ? undefined
    : (shown.find((r) => r.order.id === selectedId) ?? shown[0]);

  const act = async (order: QueueOrder, write: () => Promise<ReviewOutcome>): Promise<boolean> => {
    setActing(true);
    try {
      const result = await write();
      setOrders((curr) =>
        curr.map((o) => (o.id === order.id ? { ...o, status: result.status } : o)),
      );
      toast[result.tone](result.title, { description: result.description });
      return true;
    } catch (e) {
      toast.error(e instanceof OrderMovedOn ? "Order already updated" : "Nothing was changed", {
        description: e instanceof Error ? e.message : String(e),
      });
      return false;
    } finally {
      setActing(false);
    }
  };

  const known = !loading && !error;
  const doneRows = done?.of === `${facility}:${tab}` ? done : null;
  const oldest = shown.reduce((t, r) => Math.min(t, wait(r.order) || Infinity), Infinity);
  return (
    <main className="min-h-screen bg-background">
      <BoardHeader title="Pharmacy" subtitle={`On duty: ${pharm.name}`} />
      <WorkQueue
        label="Medication orders"
        tabs={[
          { id: "verify", label: "To verify", count: known ? waiting.length : null },
          { id: "held", label: "On hold", count: known ? held.length : null },
          { id: "given", label: "Dispensed or given", count: counts.given },
          { id: "rejected", label: "Rejected", count: counts.rejected },
        ]}
        tab={tab}
        onTab={(id) => {
          setTab(id as Tab);
          setSelectedId(null);
        }}
        note={
          isDone(tab)
            ? (counts[tab] ?? 0) > DONE_LIMIT && `Latest ${DONE_LIMIT}`
            : known && isFinite(oldest) && `Longest wait ${formatElapsed(oldest, now)}`
        }
        detailLabel={selected ? `Order: ${orderDrug(selected.order)}` : "Order"}
        detail={
          selected && (
            <OrderPane
              key={selected.order.id}
              order={selected.order}
              alert={selected.alert}
              now={now}
              acting={acting}
              can={{ verify: can("btn_verify_med"), reject: can("btn_dispense_med") }}
              onVerify={() =>
                void act(selected.order, () => approveOrder(selected.order, pharm.name))
              }
              onReject={(name) => setRejecting({ order: selected.order, name })}
            />
          )
        }
      >
        {isDone(tab) ? (
          <DataTable
            key={tab}
            id="pharmacy-finished"
            label={tab === "given" ? "Dispensed and given orders" : "Rejected orders"}
            columns={DONE_COLUMNS(now)}
            rows={doneRows?.rows ?? []}
            rowKey={(m) => m.id}
            loading={!doneRows}
            error={doneRows?.error ? `Could not load these orders: ${doneRows.error}` : null}
            onRetry={() => setAttempt((n) => n + 1)}
            filter="Find patient, MRN or drug"
            csvName={tab === "given" ? "dispensed-orders" : "rejected-orders"}
            empty={
              <EmptyState
                title={tab === "given" ? "Nothing dispensed yet" : "No rejected orders"}
                description={`No such orders at ${facility}.`}
              />
            }
          />
        ) : (
          <DataTable
            key={tab}
            id={`pharmacy-${tab}`}
            label={tab === "held" ? "Orders on hold" : "Orders to verify"}
            columns={reviewColumns(now, tab === "held")}
            rows={shown}
            rowKey={(r) => r.order.id}
            loading={loading}
            error={error ? `Could not load the orders: ${error}` : null}
            onRetry={() => setAttempt((n) => n + 1)}
            filter="Find patient, MRN or drug"
            csvName={tab === "held" ? "orders-on-hold" : "orders-to-verify"}
            onRowActivate={(r) => setSelectedId(r.order.id)}
            selectedKey={selected?.order.id}
            severity={(r) => (tab === "held" || r.urgent ? "critical" : "none")}
            empty={
              <EmptyState
                title={tab === "held" ? "Nothing on hold" : "Nothing to verify"}
                description={
                  tab === "held"
                    ? "No order is held by a safety alert."
                    : `Every order at ${facility} has been reviewed.`
                }
              />
            }
          />
        )}
      </WorkQueue>
      {rejecting && (
        <RejectDialog
          order={rejecting.order}
          acting={acting}
          onClose={() => setRejecting(null)}
          onReject={async (reason) => {
            const { order, name } = rejecting;
            if (await act(order, () => rejectOrder(order, pharm.name, reason, name)))
              setRejecting(null);
          }}
        />
      )}
    </main>
  );
}

export const Route = createFileRoute("/pharmacy-queue")({
  head: titleHead("Pharmacy"),
  component: PharmacyQueue,
});
