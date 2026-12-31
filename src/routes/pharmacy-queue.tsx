import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, CheckCircle2, Inbox, Loader2, Pill, XCircle } from "lucide-react";
import { BoardHeader } from "@/components/BoardShell";
import { ModuleRibbon, SectionHeader } from "@/components/ClinicalShell";
import { supabase } from "@/integrations/supabase/client";
import { useFacility, useActiveStaff } from "@/lib/facility-context";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { InfoHint } from "@/components/ui/info-hint";
import { SlaCountdown } from "@/components/patient/SlaCountdown";
import { autoDecisionFor, SAFETY_AUTO_REJECT_THRESHOLD } from "@/lib/safety-alert-resolution";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/common/StatusBadge";
import { EmptyState } from "@/components/common/EmptyState";
import { LoadingValue, TableSkeleton } from "@/components/common/LoadingSkeleton";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { severityRowVariants } from "@/components/common/SeverityRow";
import { titleHead } from "@/lib/page-title";
import { formatDateTime, formatTime } from "@/lib/format";
import { readFailed } from "@/lib/read-error";
import { InlineError } from "@/components/common/InlineError";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { allergyStatus, type AllergyStatus } from "@/lib/allergies";
import { isReason } from "@/lib/order-basket";
import { MED_STATUSES, canVerify, medOrderState, medStatusLabel } from "@/lib/order-status";
import {
  OrderMovedOn,
  approveOrder,
  heldReason,
  orderDrug,
  orderMrn,
  rejectOrder,
  type ReviewOutcome,
} from "@/lib/pharmacy-review";

type HeldAlert = {
  id: string;
  kind: string;
  medication_order_id: string | null;
  auto_resolve_at: string | null;
  risk_score: number | null;
  created_at: string;
  drug: string | null;
  drug_b: string | null;
  allergy_name: string | null;
  family: string | null;
  severity: string | null;
};

type Order = {
  id: string;
  mrn: string | null;
  patient_mrn?: string | null;
  drug_name: string | null;
  medication_name?: string | null;
  dose: string | null;
  route: string | null;
  frequency: string | null;
  status: string | null;
  facility_name?: string | null;
  created_at?: string | null;
  approved_at?: string | null;
  dispensed_at?: string | null;
  administered_at?: string | null;
  ordering_physician?: string | null;
};

type Patient = {
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  age: number | null;
  gender: string | null;
  room: string | null;
  diagnosis: string | null;
  chief_complaint: string | null;
  allergies: string | null;
  environmental_allergies: string | null;
};

/** Orders shown for review: those that wait for verification, and those a safety alert holds. */
const REVIEW_STATUSES = [...MED_STATUSES.waiting, ...MED_STATUSES.held];
const DONE_STATUSES = [...MED_STATUSES.dispensed, ...MED_STATUSES.given, ...MED_STATUSES.rejected];

interface BoardPatient {
  mrn: string;
  name: string;
  admission_time: string | null;
}

interface DispensedRow {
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
  ordering_physician: string | null;
  facility_name: string | null;
  verified_by: string | null;
}

interface DispensedFeedRow {
  key: string;
  timestamp: string | null;
  patient_name: string;
  patient_mrn: string;
  drug_name: string;
  dose: string | null;
  route: string | null;
  frequency: string | null;
  status: string;
  pharmacist: string;
}

const FEED_TONE: Record<string, "success" | "critical"> = {
  given: "success",
  rejected: "critical",
};

const DISPENSED_COLUMNS: DataTableColumn<DispensedFeedRow>[] = [
  {
    id: "time",
    header: "Timestamp",
    value: (m) => m.timestamp,
    text: (m) => formatDateTime(m.timestamp, { seconds: true, empty: "Just now" }),
    cell: (m) => formatDateTime(m.timestamp, { seconds: true, empty: "Just now" }),
    className: "whitespace-nowrap",
  },
  {
    id: "patient",
    header: "Patient",
    value: (m) => m.patient_name,
    className: "whitespace-nowrap font-medium text-ink",
  },
  {
    id: "mrn",
    header: "MRN",
    value: (m) => m.patient_mrn,
    className: "whitespace-nowrap font-mono",
  },
  {
    id: "order",
    header: "Medication Order",
    value: (m) =>
      [m.drug_name, m.dose, m.route, m.frequency].filter(Boolean).join(" ") || "Unknown",
  },
  {
    id: "status",
    header: "Status",
    value: (m) => medStatusLabel(m.status),
    cell: (m) => (
      <StatusBadge
        status={FEED_TONE[medOrderState(m.status) ?? ""] ?? "info"}
        label={medStatusLabel(m.status)}
      />
    ),
  },
  { id: "pharmacist", header: "Verifying PharmD", value: (m) => m.pharmacist },
];

function PharmacyQueue() {
  const { facility } = useFacility();
  const pharm = useActiveStaff("PharmD");
  const { can } = useRolePermissions("PharmD");
  const automationEnabled = useAutomationEnabled();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The orders of this facility were read at least once: only then is an empty list an answer. */
  const [ordersRead, setOrdersRead] = useState(false);
  const [ordersAttempt, setOrdersAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dispensed, setDispensed] = useState<DispensedRow[]>([]);
  const [dispensedState, setDispensedState] = useState<"loading" | "ready" | "failed">("loading");
  const [dispensedError, setDispensedError] = useState<string | null>(null);
  const [dispensedAttempt, setDispensedAttempt] = useState(0);
  const [countsState, setCountsState] = useState<"loading" | "ready" | "failed">("loading");
  const [boardPatients, setBoardPatients] = useState<BoardPatient[]>([]);
  const [heldAlerts, setHeldAlerts] = useState<HeldAlert[]>([]);
  const [heldFailed, setHeldFailed] = useState(false);
  const [nowTs, setNowTs] = useState<number>(Date.now());

  const [patient, setPatient] = useState<Patient | null>(null);
  const [allergies, setAllergies] = useState<AllergyStatus | null>(null);
  const [contextState, setContextState] = useState<"loading" | "ready" | "failed">("loading");
  const [contextAttempt, setContextAttempt] = useState(0);
  const [acting, setActing] = useState(false);
  const [rejecting, setRejecting] = useState<Order | null>(null);
  // Real, uncapped KPI counts (head counts, not the length of the capped
  // 150-row `dispensed` feed array below) — kept separate so a true
  // administered count is never conflated with rejected orders under one
  // green tile.
  const [administeredCount, setAdministeredCount] = useState(0);
  const [rejectedCount, setRejectedCount] = useState(0);

  // What was read for the last facility says nothing about this one. Declared first, so that it runs before the reads.
  useEffect(() => {
    setLoading(true);
    setError(null);
    setOrdersRead(false);
    setDispensedState("loading");
    setCountsState("loading");
  }, [facility]);

  // Load the Nursing Board roster (latest 25 admitted patients) for the
  // active facility — same source the Nursing Board / Lab Board use.
  useEffect(() => {
    let active = true;
    const loadBoard = async () => {
      const { data } = await fetchWithTimeout(
        async () => {
          const res = await supabase
            .from("patients")
            .select("mrn, first_name, last_name, name, admission_time")
            .eq("facility_name", facility)
            .eq("status", "Admitted")
            .order("admission_time", { ascending: false })
            .limit(25);
          return { data: res.data, error: res.error };
        },
        { data: [], error: null },
      );
      if (!active) return;
      const rows =
        (data as Array<{
          mrn: string | null;
          first_name: string | null;
          last_name: string | null;
          name: string | null;
          admission_time: string | null;
        }> | null) ?? [];
      setBoardPatients(
        rows
          .filter((p): p is typeof p & { mrn: string } => !!p.mrn)
          .map((p) => ({
            mrn: p.mrn,
            name: (p.name ?? [p.first_name, p.last_name].filter(Boolean).join(" ")) || "Unknown",
            admission_time: p.admission_time,
          })),
      );
    };
    loadBoard();
    let boardTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleBoard = () => {
      if (boardTimer) clearTimeout(boardTimer);
      boardTimer = setTimeout(() => {
        boardTimer = null;
        void loadBoard();
      }, 300);
    };
    const channel = supabase
      .channel(`pharmacy-board-${facility}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "patients" }, scheduleBoard)
      .subscribe();
    return () => {
      active = false;
      if (boardTimer) clearTimeout(boardTimer);
      supabase.removeChannel(channel);
    };
  }, [facility]);

  // Live SLA countdown for HELD_SAFETY_REVIEW rows — pulls the linked
  // clinical_safety_alerts (Pending Review) for the currently-visible
  // held orders so the row shows time-until-auto-decision instead of a
  // static "On Hold" badge. 1s ticker drives countdown re-render.
  useEffect(() => {
    const id = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const heldOrderIds = useMemo(
    () => orders.filter((o) => medOrderState(o.status) === "held").map((o) => o.id),
    [orders],
  );
  const heldOrderIdsKey = heldOrderIds.join(",");

  useEffect(() => {
    if (heldOrderIds.length === 0) {
      setHeldAlerts([]);
      return;
    }
    let active = true;
    const load = async () => {
      const { data, error } = await supabase
        .from("clinical_safety_alerts")
        .select(
          "id, kind, medication_order_id, auto_resolve_at, risk_score, created_at, drug, drug_b, allergy_name, family, severity",
        )
        .eq("status", "Pending Review")
        .in("medication_order_id", heldOrderIds);
      if (!active) return;
      setHeldFailed(!!error);
      if (!error) setHeldAlerts((data ?? []) as HeldAlert[]);
    };
    load();
    const channel = supabase
      .channel(`pharmacy-held-alerts-${heldOrderIdsKey}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "clinical_safety_alerts" },
        () => load(),
      )
      .subscribe();
    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [heldOrderIdsKey]);

  const heldAlertByOrderId = useMemo(() => {
    const m = new Map<string, HeldAlert>();
    for (const a of heldAlerts) {
      if (a.medication_order_id) m.set(a.medication_order_id, a);
    }
    return m;
  }, [heldAlerts]);

  // Orders that wait for verification, and those on hold. A dispensed, given or rejected order is finished here and is
  // listed in the feed below instead.
  useEffect(() => {
    let active = true;
    (async () => {
      const { data, error } = await fetchWithTimeout(
        async () => {
          const res = await supabase
            .from("medication_orders")
            .select(
              "id, mrn, patient_mrn, drug_name, medication_name, dose, route, frequency, status, facility_name, created_at, approved_at, dispensed_at, administered_at, ordering_physician",
            )
            .eq("facility_name", facility)
            .in("status", REVIEW_STATUSES)
            .order("created_at", { ascending: false })
            .limit(200);
          return { data: res.data, error: res.error };
        },
        { data: null, error: DATABASE_TIMEOUT },
      );
      if (!active) return;
      if (error) setError(error.message);
      else {
        setError(null);
        setOrders((data ?? []) as Order[]);
        setOrdersRead(true);
      }
      setLoading(false);
    })();

    const channel = supabase
      .channel("pharmacy-orders")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "medication_orders" },
        (payload) => {
          const row = (payload.new ?? payload.old) as Order | undefined;
          if (!row) return;
          setOrders((prev) => {
            const without = prev.filter((o) => o.id !== row.id);
            const state = medOrderState((payload.new as Order)?.status);
            if (payload.eventType !== "DELETE" && (state === "waiting" || state === "held")) {
              const next = payload.new as Order;
              if ((next.facility_name ?? "Memorial Hospital") !== facility) return without;
              return [next, ...without];
            }
            return without;
          });
        },
      )
      .subscribe();
    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [facility, ordersAttempt]);

  const visibleOrders = useMemo(
    () => orders.filter((o) => (o.facility_name ?? "Memorial Hospital") === facility),
    [orders, facility],
  );
  const waiting = useMemo(() => visibleOrders.filter((o) => canVerify(o.status)), [visibleOrders]);
  const held = useMemo(
    () => visibleOrders.filter((o) => medOrderState(o.status) === "held"),
    [visibleOrders],
  );

  // Finished medication orders — live feed sourced from medication_orders.
  // Refetches on any change to the table so the dashboard stays in sync with
  // the global state the moment a new patient is admitted or a dose is given.
  useEffect(() => {
    let active = true;
    const loadDispensed = async () => {
      const { data, error } = await supabase
        .from("medication_orders")
        .select(
          "id, mrn, patient_mrn, patient_name, drug_name, medication_name, dose, route, frequency, status, updated_at, administered_at, created_at, ordering_physician, facility_name, verified_by",
        )
        .eq("facility_name", facility)
        .in("status", DONE_STATUSES)
        .order("updated_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false, nullsFirst: false })
        .limit(150);
      if (!active) return;
      setDispensedState(error ? "failed" : "ready");
      setDispensedError(error ? error.message : null);
      if (!error) setDispensed(data ?? []);
    };
    // Real counts for the KPI tiles — exact head counts against the full
    // table, not the length of the 150-row capped feed array above, with
    // administered and rejected orders counted apart.
    const loadCounts = async () => {
      const [administered, rejected] = await Promise.all([
        supabase
          .from("medication_orders")
          .select("id", { count: "exact", head: true })
          .eq("facility_name", facility)
          .in("status", [...MED_STATUSES.given]),
        supabase
          .from("medication_orders")
          .select("id", { count: "exact", head: true })
          .eq("facility_name", facility)
          .in("status", [...MED_STATUSES.rejected]),
      ]);
      if (!active) return;
      const failed = administered.error ?? rejected.error;
      setCountsState(failed ? "failed" : "ready");
      if (failed) return;
      setAdministeredCount(administered.count ?? 0);
      setRejectedCount(rejected.count ?? 0);
    };
    loadDispensed();
    loadCounts();
    let dispensedTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleDispensed = () => {
      if (dispensedTimer) clearTimeout(dispensedTimer);
      dispensedTimer = setTimeout(() => {
        dispensedTimer = null;
        void loadDispensed();
        void loadCounts();
      }, 300);
    };
    const channel = supabase
      .channel(`pharmacy-dispensed-${facility}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "medication_orders" },
        (payload) => {
          // Instant optimistic prepend so meds inserted by backend SQL
          // triggers (auto_order_ghost_labs, etc.) appear immediately
          // without waiting for the broader refetch below.
          const row = payload.new as DispensedRow | null;
          if (row && row.facility_name === facility) {
            setDispensed((prev) => (prev.some((o) => o.id === row.id) ? prev : [row, ...prev]));
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "medication_orders" },
        scheduleDispensed,
      )
      .subscribe();
    return () => {
      active = false;
      if (dispensedTimer) clearTimeout(dispensedTimer);
      supabase.removeChannel(channel);
    };
  }, [facility, dispensedAttempt]);

  // For each patient currently on the Nursing Board, surface their exact
  // administered medications — mirroring the patient chart's MAR.
  // Real medication_orders rows win; otherwise fall back to the same
  // deterministic per-MRN panel the admission randomizer would have seeded.
  const recentDispensed: DispensedFeedRow[] = useMemo(() => {
    // Per-row verification actor (`medication_orders.verified_by`): the PharmD who approved it here, or the
    // facility's pharmacist marked "(simulated)" that the database records when automation dispenses it. A row
    // without one says so plainly.
    const rows: DispensedFeedRow[] = [];
    for (const o of dispensed) {
      if ((o.facility_name ?? facility) !== facility) continue;
      if (!["dispensed", "given", "rejected"].includes(medOrderState(o.status) ?? "")) continue;
      const mrn = o.patient_mrn ?? o.mrn;
      if (!mrn) continue;
      rows.push({
        key: o.id,
        timestamp: o.updated_at ?? o.administered_at ?? o.created_at,
        patient_name: o.patient_name || "Unknown",
        patient_mrn: mrn,
        drug_name: orderDrug(o),
        dose: o.dose,
        route: o.route,
        frequency: o.frequency,
        status: o.status ?? "Administered",
        pharmacist: o.verified_by ?? "Not recorded",
      });
    }

    rows.sort((a, b) => {
      const ta = a.timestamp ? new Date(a.timestamp).getTime() : 0;
      const tb = b.timestamp ? new Date(b.timestamp).getTime() : 0;
      return tb - ta;
    });
    return rows.slice(0, 150);
  }, [dispensed, facility]);

  const selected = useMemo(
    () => [...waiting, ...held].find((o) => o.id === selectedId) ?? null,
    [waiting, held, selectedId],
  );

  const selectedAlert = selected ? heldAlertByOrderId.get(selected.id) : undefined;

  // The patient and their allergies, read again for every order. A pharmacist cannot verify against allergies the
  // screen has not read, so approval waits for this.
  const selectedMrn = orderMrn(selected);
  useEffect(() => {
    setPatient(null);
    setAllergies(null);
    setContextState(selectedMrn ? "loading" : "failed");
    if (!selectedMrn) return;
    let active = true;
    (async () => {
      const [p, a] = await Promise.all([
        supabase
          .from("patients")
          .select(
            "mrn, first_name, last_name, age, gender, room, diagnosis, chief_complaint, allergies, environmental_allergies",
          )
          .eq("mrn", selectedMrn)
          .maybeSingle(),
        supabase.from("allergies").select("substance, reaction, status").eq("mrn", selectedMrn),
      ]);
      if (!active) return;
      if (p.error || a.error) {
        setContextState("failed");
        return;
      }
      setPatient(p.data);
      setAllergies(
        allergyStatus(
          p.data ?? {},
          // A row that was withdrawn is not an allergy; a row without a status still is.
          (a.data ?? []).filter((r) => !/inactive|resolved|refuted|error/i.test(r.status ?? "")),
        ),
      );
      setContextState("ready");
    })();
    return () => {
      active = false;
    };
  }, [selectedMrn, contextAttempt]);

  // Start with the first order that can be verified, and move on when the selected one leaves the list. An order on
  // hold is only opened by a click.
  useEffect(() => {
    if (!selected) setSelectedId(waiting[0]?.id ?? null);
  }, [waiting, selected]);

  const act = async (order: Order, write: () => Promise<ReviewOutcome>): Promise<boolean> => {
    setActing(true);
    try {
      const done = await write();
      setOrders((curr) => curr.map((o) => (o.id === order.id ? { ...o, status: done.status } : o)));
      toast[done.tone](done.title, { description: done.description });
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

  return (
    <main className="min-h-screen bg-slate-50">
      <BoardHeader
        title={`Pharmacy Workspace: ${pharm.name} | ${pharm.facility}`}
        badge="Pharmacy · PharmD"
        subtitle={`${pharm.ward} · Order verification & clinical review`}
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
        module="PHA"
        context={`${facility} · Central Pharmacy`}
        stats={[
          {
            label: "Pending",
            value: (
              <LoadingValue loading={loading} failed={!!error && !ordersRead}>
                {waiting.length}
              </LoadingValue>
            ),
            tone: loading || error ? "default" : waiting.length > 0 ? "warn" : "good",
          },
          {
            label: "On hold",
            value: (
              <LoadingValue loading={loading} failed={!!error && !ordersRead}>
                {held.length}
              </LoadingValue>
            ),
            tone: loading || error ? "default" : held.length > 0 ? "warn" : "good",
          },
          {
            label: "Administered",
            value: (
              <LoadingValue loading={countsState === "loading"} failed={countsState === "failed"}>
                {administeredCount}
              </LoadingValue>
            ),
            tone: countsState === "ready" ? "good" : "default",
          },
          {
            label: "Rejected",
            value: (
              <LoadingValue loading={countsState === "loading"} failed={countsState === "failed"}>
                {rejectedCount}
              </LoadingValue>
            ),
            tone: countsState !== "ready" ? "default" : rejectedCount > 0 ? "bad" : "good",
          },
          { label: "Pharmacist on duty", value: pharm.name },
          {
            label: "Mode",
            value:
              automationEnabled === null
                ? "Checking"
                : automationEnabled
                  ? "Verification"
                  : "Manual Approval",
          },
        ]}
      />
      {automationEnabled === false && (
        <div className="mx-4 mt-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-800 md:mx-6">
          <span className="font-bold uppercase tracking-wider">Manual Approval Mode</span> — AI
          engines are OFF. Medication orders will NOT auto-verify. Every order must be reviewed and
          approved here before it reaches the MAR.
        </div>
      )}
      <div className="grid grid-cols-12 gap-4 p-4 md:px-6">
        {/* Inbox */}
        <aside className="col-span-12 lg:col-span-4 xl:col-span-3">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-sm">
            <SectionHeader
              icon={<Inbox className="h-3.5 w-3.5" />}
              title="To verify"
              subtitle="Live"
              right={
                <span className="font-mono">
                  <LoadingValue loading={loading} failed={!!error && !ordersRead}>
                    {waiting.length}
                  </LoadingValue>
                </span>
              }
            />
            <div className="max-h-[calc(100vh-160px)] overflow-y-auto divide-y divide-slate-100">
              {loading && (
                <div className="p-3">
                  <TableSkeleton rows={4} columns={2} />
                </div>
              )}
              {!loading && error && (
                <div className="p-3">
                  <InlineError
                    message={
                      readFailed("The orders", error) +
                      (ordersRead ? " What is shown may be out of date." : "")
                    }
                    onRetry={() => {
                      setLoading(!ordersRead);
                      setOrdersAttempt((n) => n + 1);
                    }}
                  />
                </div>
              )}
              {!loading && waiting.length === 0 && !error && (
                <EmptyState
                  icon={CheckCircle2}
                  description={`Queue clear — no pending prescriptions for ${facility}.`}
                />
              )}
              {[...waiting, ...held].map((o) => {
                const active = o.id === selectedId;
                const isHeld = medOrderState(o.status) === "held";
                return (
                  <button
                    key={o.id}
                    onClick={() => setSelectedId(o.id)}
                    aria-pressed={active}
                    className={cn(
                      severityRowVariants({ severity: isHeld ? "critical" : "none" }),
                      "ml-0 w-full text-left pr-4 py-3 transition",
                      active
                        ? "bg-navy text-white"
                        : isHeld
                          ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                          : "hover:bg-slate-50",
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-medium min-w-0 break-words flex items-center gap-1.5">
                        <Pill
                          className={`h-3.5 w-3.5 shrink-0 ${active ? "text-white/80" : "text-amber-600"}`}
                        />
                        {orderDrug(o)}
                      </div>
                      {(() => {
                        if (isHeld) {
                          const alert = heldAlertByOrderId.get(o.id);
                          if (alert) {
                            const score = alert.risk_score ?? 50;
                            const willReject = autoDecisionFor(alert) === "Rejected";
                            return (
                              <span className="flex w-full flex-wrap items-center gap-1.5">
                                <StatusBadge
                                  status={willReject ? "critical" : "warning"}
                                  label={`Risk ${score}/100 — will auto-${willReject ? "reject" : "override"}`}
                                  title={`Auto-decision band: score ≥ ${SAFETY_AUTO_REJECT_THRESHOLD} = Reject, < ${SAFETY_AUTO_REJECT_THRESHOLD} = Override`}
                                />
                                <SlaCountdown
                                  autoResolveAt={alert.auto_resolve_at}
                                  createdAt={alert.created_at}
                                  nowTs={nowTs}
                                  compact
                                />
                                <InfoHint text="Frozen because clinical_safety_alerts fired a drug-allergy or drug-drug conflict for this order. The linked alert auto-resolves within 45 s: risk ≥ SAFETY_AUTO_REJECT_THRESHOLD flips the order to REJECTED_SAFETY_ALERT (with an auto-substituted alternate); lower risk releases it back to PENDING_PHARMACY. A clinician can act sooner from the Physician Dashboard or System Admin → Safety Alerts." />
                              </span>
                            );
                          }
                          return (
                            <span className="flex w-full flex-wrap items-center gap-1.5">
                              <StatusBadge status="warning" label="On Hold — Safety Review" />
                              <InfoHint text="Frozen because clinical_safety_alerts fired a drug-allergy or drug-drug conflict for this order. It cannot be approved here until the linked alert resolves (manually or via the 45s SLA)." />
                            </span>
                          );
                        }
                        const label = medStatusLabel(o.status);
                        return (
                          <StatusBadge
                            status={label === "Ordered" ? "info" : "warning"}
                            label={label}
                          />
                        );
                      })()}
                    </div>
                    <div
                      className={`mt-0.5 text-[11px] break-words ${active ? "text-white/75" : "text-slate-500"}`}
                    >
                      {[o.dose, o.route, o.frequency].filter(Boolean).join(" · ") ||
                        "Dose not recorded"}
                    </div>
                    <div
                      className={`mt-1 text-[11px] font-mono ${active ? "text-white/70" : "text-slate-400"}`}
                    >
                      {orderMrn(o) ?? "—"}
                    </div>
                    {/* Chronology — 4-phase timestamp pipeline */}
                    {(() => {
                      const fmt = (t?: string | null) =>
                        t ? formatTime(t, { seconds: true }) : "—";
                      const muted = active ? "text-white/60" : "text-slate-400";
                      const lit = active ? "text-white" : "text-slate-700";
                      const steps: { k: string; ts?: string | null }[] = [
                        { k: "Ord", ts: o.created_at },
                        { k: "Vrf", ts: o.approved_at },
                        { k: "Dsp", ts: o.dispensed_at },
                        { k: "Adm", ts: o.administered_at },
                      ];
                      return (
                        <div
                          className={`mt-1 flex flex-wrap items-center gap-x-2 text-[10px] font-mono ${muted}`}
                        >
                          {steps.map((s, idx) => (
                            <span key={s.k} className={s.ts ? lit : muted}>
                              {s.k} {fmt(s.ts)}
                              {idx < steps.length - 1 ? " ›" : ""}
                            </span>
                          ))}
                        </div>
                      );
                    })()}
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        {/* Processing panel */}
        <section className="col-span-12 lg:col-span-8 xl:col-span-9 space-y-4">
          {!selected ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-12 text-center text-sm text-slate-500">
              {loading
                ? "Reading the orders…"
                : error && !ordersRead
                  ? "The orders could not be read, so none can be shown here."
                  : "No order is selected. Orders on hold can be opened to see why."}
            </div>
          ) : (
            <>
              {/* Order + Patient banner */}
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                      Requested Order
                    </div>
                    <div className="mt-1 text-lg font-semibold text-slate-900">
                      {orderDrug(selected)}
                    </div>
                    <div className="text-sm text-slate-600">
                      <span className="font-medium">{selected.dose}</span>
                      <span className="mx-1.5 text-slate-300">·</span>
                      {selected.route}
                      <span className="mx-1.5 text-slate-300">·</span>
                      {selected.frequency}
                    </div>
                  </div>
                  <div className="sm:text-right">
                    <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                      Patient
                    </div>
                    <div className="mt-1 text-sm font-semibold text-slate-900">
                      {contextState === "loading"
                        ? "Loading…"
                        : patient
                          ? `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim()
                          : "—"}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {orderMrn(selected) ?? "—"}
                      {patient?.room && <> · Rm {patient.room}</>}
                    </div>
                    {patient && (
                      <div className="text-[11px] text-slate-500">
                        {patient.age ?? "—"} {patient.gender ?? ""} ·{" "}
                        {patient.diagnosis || patient.chief_complaint || "—"}
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-4 border-t border-slate-100 pt-4" data-testid="rx-allergies">
                  <div className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                    Allergies
                  </div>
                  <AllergyLine
                    state={contextState}
                    allergies={allergies}
                    onRetry={() => setContextAttempt((n) => n + 1)}
                  />
                </div>

                {/* Actions: none but an explanation for an order this screen may not decide. */}
                {canVerify(selected.status) ? (
                  <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
                    <div className="inline-flex items-center gap-1">
                      <button
                        onClick={() => void act(selected, () => approveOrder(selected, pharm.name))}
                        disabled={acting || contextState !== "ready" || !can("btn_verify_med")}
                        title={
                          can("btn_verify_med")
                            ? undefined
                            : "Action disabled — contact admin to activate"
                        }
                        className="inline-flex h-9 items-center gap-2 rounded-md bg-teal-fill px-4 text-sm font-medium text-white shadow-sm transition hover:bg-teal-fill/90 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {acting ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-4 w-4" />
                        )}
                        Approve &amp; Verify → Send to MAR
                      </button>
                      <InfoHint text="Sets status = Approved, which immediately surfaces this order on the nursing task board (MAR) as ready to administer. Cannot be undone from this screen." />
                    </div>
                    <div className="inline-flex items-center gap-1">
                      <button
                        onClick={() => setRejecting(selected)}
                        disabled={acting || !can("btn_dispense_med")}
                        title={
                          can("btn_dispense_med")
                            ? undefined
                            : "Action disabled — contact admin to activate"
                        }
                        className="inline-flex h-9 items-center gap-2 rounded-md border border-red-200 bg-white px-4 text-sm font-medium text-red-700 shadow-sm transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <XCircle className="h-4 w-4" />
                        Reject Order
                      </button>
                      <InfoHint text="Sets status = REJECTED and asks for a reason, which is kept with the order changes. The medication never reaches the MAR." />
                    </div>
                    <div className="text-[11px] text-slate-500 sm:ml-auto">
                      Approval routes status to{" "}
                      <span className="font-mono text-slate-700">Approved</span>
                    </div>
                  </div>
                ) : (
                  <div
                    className="mt-4 border-t border-slate-100 pt-4 text-sm text-slate-700"
                    data-testid="rx-held"
                  >
                    <div className="font-semibold text-slate-900">
                      {medStatusLabel(selected.status)}. It cannot be approved here.
                    </div>
                    <p className="mt-1">
                      {selectedAlert
                        ? `${heldReason(selectedAlert)}${selectedAlert.severity ? ` (${selectedAlert.severity.toLowerCase()} severity)` : ""}`
                        : heldFailed
                          ? "The reason could not be read. It is on the Physician board and in Safety Alerts."
                          : "The reason is not recorded with this order."}
                    </p>
                    <p className="mt-1 text-slate-500">
                      The alert is decided on the Physician board or in Safety Alerts.
                    </p>
                  </div>
                )}
              </div>
            </>
          )}

          {/* Finished orders */}
          <div>
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-sm">
              <SectionHeader
                tone="teal"
                icon={<span>💊</span>}
                title={`Dispensed, given and rejected orders — ${facility}`}
                subtitle="Auto-Updating · Newest first"
                right={<span className="font-mono">LIVE</span>}
              />
              <DataTable
                id="pharmacy-dispatched"
                label="Dispensed, given and rejected orders"
                columns={DISPENSED_COLUMNS}
                rows={recentDispensed}
                rowKey={(m) => m.key}
                loading={dispensedState === "loading"}
                error={
                  dispensedState === "failed"
                    ? readFailed("The finished orders", dispensedError) +
                      (recentDispensed.length > 0 ? " What is shown may be out of date." : "")
                    : null
                }
                onRetry={() => setDispensedAttempt((n) => n + 1)}
                head="navy"
                className="[&_:is(th,td):first-child]:pl-4 [&_:is(th,td):last-child]:pr-4 [&_table]:min-w-[840px]"
                empty={
                  <EmptyState
                    className="border-0 rounded-none"
                    description={`No dispensed, given or rejected orders yet for patients at ${facility}.`}
                  />
                }
              />
            </div>
          </div>
        </section>
      </div>
      {rejecting && (
        <RejectDialog
          order={rejecting}
          acting={acting}
          onClose={() => setRejecting(null)}
          onReject={async (reason) => {
            const name = patient
              ? `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() || null
              : null;
            if (await act(rejecting, () => rejectOrder(rejecting, pharm.name, reason, name)))
              setRejecting(null);
          }}
        />
      )}
    </main>
  );
}

/** The patient's allergies as the chart has them: recorded, none, or not recorded, which is not "none". */
function AllergyLine({
  state,
  allergies,
  onRetry,
}: {
  state: "loading" | "ready" | "failed";
  allergies: AllergyStatus | null;
  onRetry: () => void;
}) {
  if (state === "failed")
    return (
      <InlineError
        message="The allergies could not be read, so this order cannot be verified."
        onRetry={onRetry}
      />
    );
  if (!allergies) return <p className="mt-1 text-sm text-slate-500">Loading…</p>;
  if (allergies.state === "recorded")
    return (
      <p className="mt-1 text-sm font-semibold text-red-700">
        {allergies.items.map((a) => (a.reaction ? `${a.name} (${a.reaction})` : a.name)).join(", ")}
      </p>
    );
  return (
    <p className="mt-1 text-sm text-slate-700">
      {allergies.state === "none"
        ? "No known allergies"
        : "Not recorded. Ask before verifying: this does not mean there are none."}
    </p>
  );
}

function RejectDialog({
  order,
  acting,
  onClose,
  onReject,
}: {
  order: Order;
  acting: boolean;
  onClose: () => void;
  onReject: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <Dialog open onOpenChange={(open) => !open && !acting && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reject {orderDrug(order)}</DialogTitle>
          <DialogDescription>
            The order will not reach the MAR and the prescriber has to order again.
          </DialogDescription>
        </DialogHeader>
        <Label htmlFor="reject-reason">Reason (required)</Label>
        <Textarea
          id="reject-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="mt-1"
        />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={acting}>
            Keep the order
          </Button>
          <Button
            variant="destructive"
            onClick={() => onReject(reason)}
            disabled={acting || !isReason(reason)}
          >
            Reject order
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export const Route = createFileRoute("/pharmacy-queue")({
  head: titleHead("Pharmacy"),
  component: PharmacyQueue,
});
