import { createFileRoute, useHydrated } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { BoardHeader } from "@/components/BoardShell";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Loader2, ArrowRightLeft, FlaskConical, RotateCw } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { Progress } from "@/components/ui/progress";
import { useFacility, useActiveStaff } from "@/lib/facility-context";
import { PatientFlowCensusLog } from "@/components/PatientFlowCensusLog";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { transferDeletePatientViaWorker } from "@/lib/transfer-delete-patient";
import { InfoHint } from "@/components/ui/info-hint";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { StatusBadge } from "@/components/common/StatusBadge";
import { KpiTile } from "@/components/common/KpiTile";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { LoadingValue, TableSkeleton } from "@/components/common/LoadingSkeleton";
import { severityRowVariants } from "@/components/common/SeverityRow";
import { cn } from "@/lib/utils";
import {
  DATA_WINDOW_HOURS,
  directoryRate,
  encounterCounts,
  formatShiftHours,
  staffLoad,
  windowStart,
  type DirectoryStaff,
} from "@/lib/shift-staffing";
import { MED_STATUSES } from "@/lib/order-status";
import { STAFF_ROLES, buildRoster, type RoleKey } from "@/lib/shift-roster";
import { IN_NETWORK_FACILITIES_LIST } from "../../supabase/functions/_shared/in-network-facilities";
import { titleHead } from "@/lib/page-title";
import { countError, readFailed } from "@/lib/read-error";

export const Route = createFileRoute("/admin-dashboard")({
  head: titleHead("Site Manager"),
  component: AdminDashboard,
});

interface Patient {
  id: string;
  mrn: string | null;
  name: string | null;
  first_name: string | null;
  last_name: string | null;
  room: string | null;
  code_status: string | null;
  hr: number | null;
  spo2: number | null;
  facility_name: string | null;
  status?: string | null;
  assigned_department?: string | null;
  admission_time?: string | null;
  discharge_time?: string | null;
}

/**
 * Everyone admitted now plus every encounter that started or ended inside the counting window. Older discharged rows
 * (kept only for a booked follow-up) are left out: they are not counted, and without a filter they push current
 * inpatients past the API's 1000-row page.
 */
function queryPatients() {
  const from = windowStart(Date.now());
  return supabase
    .from("patients")
    .select(
      "id,mrn,name,first_name,last_name,room,code_status,hr,spo2,facility_name,status,assigned_department,admission_time,discharge_time",
    )
    .or(`status.eq.Admitted,admission_time.gte."${from}",discharge_time.gte."${from}"`)
    .order("admission_time", { ascending: false });
}

// Roster: exactly 3 staff per role, rotating on strict 12-hour shifts.
// At any moment, slot 0 is On Duty and slot 1 is Next Shift (queued);
// slot 2 is resting. The clock advances 1 simulated hour every TICK_MS,
// and when the on-duty clinician completes 12h the rotation advances
// (slot 1 takes over, the rested clinician becomes Next Shift).
const MAX_SHIFT_HOURS = 12;
const SHIFT_MS = MAX_SHIFT_HOURS * 60 * 60 * 1000;
// Anchor at the Unix epoch so every browser/facility agrees on which
// 12h block we're in right now. Day shift = blocks at 07:00 local etc.
// We use UTC math here — shifts roll every 12h on the wall clock.
function shiftStateNow() {
  const now = Date.now();
  const block = Math.floor(now / SHIFT_MS);
  const intoMs = now - block * SHIFT_MS;
  return { block, hours: intoMs / 3_600_000 };
}

const ROLE_CAP: Record<RoleKey, number> = {
  RN: 5,
  MD: 15,
  PharmD: 50,
  Lab: 20,
  Admin: 0,
  Finance: 0,
  Reception: 0,
  Rad: 0,
};

// Single shared source of truth with the server-side transfer-delete-worker
// edge function (supabase/functions/_shared/in-network-facilities.ts) — see
// that file's header. This UI constant used to be a local, forked copy that
// the edge function never actually enforced; it's now the SAME array both
// sides import, so the two can't drift out of sync again.
const IN_NETWORK_FACILITIES = new Set<string>(IN_NETWORK_FACILITIES_LIST);

interface TransferRequest {
  id: string;
  patient_mrn: string;
  patient_name: string;
  source_facility: string;
  destination_facility: string;
  requesting_physician: string;
  reason_for_transfer: string | null;
  status: string | null;
  created_at: string | null;
  approved_by?: string | null;
  failure_reason?: string | null;
}

function roleBadgeClass(role: string) {
  switch (role) {
    case "RN":
      return "bg-sky-50 text-sky-700 ring-1 ring-sky-600/20";
    case "MD":
      return "bg-violet-50 text-violet-700 ring-1 ring-violet-600/20";
    case "PharmD":
      return "bg-amber-50 text-amber-700 ring-1 ring-amber-600/20";
    case "Finance":
      return "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20";
    default:
      return "bg-slate-100 text-slate-700 ring-1 ring-slate-600/20";
  }
}

/** Shown after a failed read while the rows of an earlier one stay on the screen. */
const MAY_BE_OLD = " What is shown may be out of date.";

function fullName(p: Patient) {
  return p.name || [p.first_name, p.last_name].filter(Boolean).join(" ") || p.mrn || "—";
}

function codeColor(c: string | null) {
  switch (c) {
    case "DNR":
      return "bg-red-50 text-red-700 ring-1 ring-red-600/20";
    case "DNI":
      return "bg-amber-50 text-amber-700 ring-1 ring-amber-600/20";
    case "Comfort":
      return "bg-slate-100 text-slate-700 ring-1 ring-slate-600/20";
    default:
      return "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20";
  }
}

function AdminDashboard() {
  const admin = useActiveStaff("Admin");
  const { facility } = useFacility();
  const { can } = useRolePermissions("Admin");
  const [patients, setPatients] = useState<Patient[]>([]);
  // `patientsRead`: the patients were read at least once. Until then every count of them is unknown, not zero.
  const [patientsRead, setPatientsRead] = useState(false);
  const [patientsError, setPatientsError] = useState<string | null>(null);
  const [pendingPharm, setPendingPharm] = useState<number | null>(null);
  const [pharmError, setPharmError] = useState<string | null>(null);
  const [pharmAttempt, setPharmAttempt] = useState(0);
  const [pharmLoading, setPharmLoading] = useState(true);
  const [loading, setLoading] = useState(true);

  // Per-role shift clock — driven by real wall-clock time. Every 12h
  // (UTC-aligned) the on-duty index rotates to the next slot, exactly
  // like a real hospital handoff.
  const roster = useMemo(() => buildRoster(facility), [facility]);
  const [shiftTick, setShiftTick] = useState(() => shiftStateNow());
  // The roster shows minutes of the current shift, which the server and the browser cannot agree on.
  const hydrated = useHydrated();

  // Pay rates come from the staff directory, the table System Admin > Users shows.
  const [staff, setStaff] = useState<DirectoryStaff[]>([]);
  const [staffLoading, setStaffLoading] = useState(true);
  const [staffError, setStaffError] = useState<string | null>(null);
  const [staffAttempt, setStaffAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setStaffLoading(true);
    void supabase
      .from("hospital_staff")
      .select("name,role,facility_name,hourly_rate")
      .eq("facility_name", facility)
      .then(({ data, error }) => {
        if (cancelled) return;
        setStaffLoading(false);
        setStaffError(error ? readFailed("The pay rates", error) : null);
        setStaff(data ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [facility, staffAttempt]);

  const [transfers, setTransfers] = useState<TransferRequest[]>([]);
  const [transfersLoading, setTransfersLoading] = useState(true);
  const [transfersRead, setTransfersRead] = useState(false);
  const [transfersError, setTransfersError] = useState<string | null>(null);
  const [stuckError, setStuckError] = useState<string | null>(null);
  const [stuckTransfers, setStuckTransfers] = useState<TransferRequest[]>([]);
  const [actingOn, setActingOn] = useState<string | null>(null);

  const loadPatients = async () => {
    const { data, error } = await fetchWithTimeout(
      async () => {
        const res = await queryPatients();
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    );
    setPatientsError(error ? error.message : null);
    if (!error) {
      setPatients((data ?? []) as Patient[]);
      setPatientsRead(true);
    }
    setLoading(false);
  };

  useEffect(() => {
    void loadPatients();
  }, []);

  // Pharmacy Bottleneck — facility-scoped. `medication_orders.facility_name`
  // IS populated. Counts the same statuses as the pharmacy queue (MED_STATUSES). Refetches whenever the facility switches so
  // the tile and its tooltip stay accurate for whichever facility is active.
  useEffect(() => {
    let cancelled = false;
    setPharmLoading(true);
    (async () => {
      const { count, error } = await fetchWithTimeout(
        async () => {
          const res = await supabase
            .from("medication_orders")
            .select("id", { count: "exact", head: true })
            .eq("facility_name", facility)
            .in("status", [...MED_STATUSES.waiting]);
          return { count: res.count, error: countError(res) };
        },
        { count: null, error: DATABASE_TIMEOUT },
      );
      if (cancelled) return;
      setPendingPharm(error ? null : (count ?? 0));
      setPharmError(error ? error.message : null);
      setPharmLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [facility, pharmAttempt]);

  // Re-sync immediately when the facility switches so the new tab shows
  // the correct current shift state without waiting for the next tick.
  useEffect(() => {
    setShiftTick(shiftStateNow());
  }, [facility]);

  const loadTransfers = async () => {
    const { data, error } = await fetchWithTimeout(
      async () => {
        const res = await supabase
          .from("patient_transfers")
          .select("*")
          .eq("status", "Pending Approval")
          .order("created_at", { ascending: false });
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    );
    setTransfersError(error ? readFailed("The transfer requests", error) : null);
    if (!error) {
      setTransfers((data ?? []) as TransferRequest[]);
      setTransfersRead(true);
    }
    setTransfersLoading(false);
  };

  // Transfers that got past CAS-approval but whose delete-worker call is
  // still in flight ('Deleting') or didn't finish ('Failed') — i.e. exactly
  // the stuck/desynced state that used to be invisible (the row just sat as
  // 'Approved' forever with no sign anything was wrong). Surfaced here with
  // a retry action instead.
  const loadStuckTransfers = async () => {
    const { data, error } = await fetchWithTimeout(
      async () => {
        const res = await supabase
          .from("patient_transfers")
          .select("*")
          .in("status", ["Deleting", "Failed"])
          .order("created_at", { ascending: false });
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    );
    setStuckError(error ? readFailed("The transfers that did not finish", error) : null);
    if (!error) setStuckTransfers((data ?? []) as TransferRequest[]);
  };

  useEffect(() => {
    loadTransfers();
    loadStuckTransfers();
  }, []);

  const facilityTransfers = useMemo(
    () => transfers.filter((t) => t.source_facility === facility),
    [transfers, facility],
  );
  const facilityStuckTransfers = useMemo(
    () => stuckTransfers.filter((t) => t.source_facility === facility),
    [stuckTransfers, facility],
  );

  // Runs the actual service-role delete-worker call and resolves the
  // transfer row to a terminal status based on the result — 'Completed' on
  // success, 'Failed' (with the reason recorded) otherwise. Shared by the
  // first attempt (from approveTransfer) and by the retry action on a
  // stuck/failed transfer, so both paths leave the transfer in a visible,
  // non-ambiguous end state instead of silently stuck as 'Approved'.
  const runDeleteAndResolve = async (t: TransferRequest) => {
    const result = await transferDeletePatientViaWorker({
      mrn: t.patient_mrn,
      transferId: t.id,
    });
    // "Already deleted" on a retry means the goal state (patient gone) is
    // already achieved — treat it as success rather than a new failure.
    const alreadyDone = result.reason === "patient_not_found_or_already_deleted";
    if ((result.ok && result.deleted) || alreadyDone) {
      await supabase
        .from("patient_transfers")
        .update({ status: "Completed", failure_reason: null })
        .eq("id", t.id);
      return { ok: true as const };
    }
    const reason =
      result.reason ?? "Patient delete could not be confirmed by transfer-delete-worker.";
    await supabase
      .from("patient_transfers")
      .update({ status: "Failed", failure_reason: reason })
      .eq("id", t.id);
    return { ok: false as const, reason };
  };

  const approveTransfer = async (t: TransferRequest) => {
    setActingOn(t.id);
    // Compare-and-swap: only approve if the request is still Pending
    // Approval, so a race with another admin acting on the same request
    // can't silently double-act on it (mirrors actOnOrder in
    // pharmacy-queue.tsx, PR #26).
    const prevTransfers = transfers;
    try {
      const { data: updData, error: updErr } = await supabase
        .from("patient_transfers")
        // approved_by: audit trail of which admin (useActiveStaff identity,
        // same convention as `ordered_by: md.name` in physician-board.tsx)
        // approved this transfer — patient_transfers previously had no
        // record of who authorized a permanent patient-record deletion.
        .update({ status: "Approved", approved_by: admin.name })
        .eq("id", t.id)
        .eq("status", "Pending Approval")
        .select("id");
      if (updErr) throw updErr;
      if (!updData || updData.length === 0) {
        setTransfers(prevTransfers);
        toast.error("Transfer already acted on", {
          description: "This transfer was already acted on by another admin.",
        });
        return;
      }

      if (IN_NETWORK_FACILITIES.has(t.destination_facility)) {
        const { error: pErr } = await supabase
          .from("patients")
          .update({
            facility_name: t.destination_facility,
            room: "Holding/ER",
          })
          .eq("mrn", t.patient_mrn);
        if (pErr) throw pErr;
        await supabase.from("patient_transfers").update({ status: "Completed" }).eq("id", t.id);
      } else {
        // Outside-network transfer: permanently delete the patient record.
        // This MUST go through the service-role `transfer-delete-worker`
        // edge function, not a direct anon `.from("patients").delete()` —
        // RLS has no anon-matching DELETE policy on `patients`, so an anon
        // delete silently affects 0 rows with no error, and this branch
        // would otherwise show a false success toast while leaving the
        // patient record completely untouched.
        //
        // Status goes Approved -> Deleting (visible "in flight" marker,
        // so a crash mid-call isn't indistinguishable from a healthy
        // 'Approved' row) -> Completed/Failed once the worker responds.
        // This replaces the old silent-desync behavior where a failed
        // worker call left the transfer permanently 'Approved' with the
        // patient never actually deleted and no way to tell or retry.
        await supabase.from("patient_transfers").update({ status: "Deleting" }).eq("id", t.id);
        const outcome = await runDeleteAndResolve(t);
        if (!outcome.ok) {
          throw new Error(outcome.reason);
        }
      }

      toast.success("Patient successfully transferred and rerouted across network servers.");
      setTransfers((cur) => cur.filter((x) => x.id !== t.id));
      await Promise.all([loadPatients(), loadStuckTransfers()]);
    } catch (e) {
      toast.error("Transfer failed", {
        description:
          (e instanceof Error ? e.message : undefined) ??
          "The transfer is now marked Failed and can be retried below.",
      });
      setTransfers((cur) => cur.filter((x) => x.id !== t.id));
      await loadStuckTransfers();
    } finally {
      setActingOn(null);
    }
  };

  // Retries the delete-worker call for a transfer stuck in 'Deleting' or
  // 'Failed' — the admin-visible counterpart to the former silent-desync
  // bug. The worker itself re-validates the destination-facility allowlist
  // every time, so a retry can't be used to smuggle through a delete that
  // the server-side check would otherwise refuse.
  const retryStuckTransfer = async (t: TransferRequest) => {
    setActingOn(t.id);
    try {
      const outcome = await runDeleteAndResolve(t);
      if (!outcome.ok) {
        toast.error("Retry failed", { description: outcome.reason });
        await loadStuckTransfers();
        return;
      }
      toast.success("Patient delete confirmed — transfer marked Completed.");
      setStuckTransfers((cur) => cur.filter((x) => x.id !== t.id));
      await loadPatients();
    } finally {
      setActingOn(null);
    }
  };

  const denyTransfer = async (t: TransferRequest) => {
    setActingOn(t.id);
    const prevTransfers = transfers;
    // Compare-and-swap guard: same rationale as approveTransfer above.
    const { data, error } = await supabase
      .from("patient_transfers")
      .update({ status: "Denied" })
      .eq("id", t.id)
      .eq("status", "Pending Approval")
      .select("id");
    setActingOn(null);
    if (error) {
      toast.error("Could not deny transfer", { description: error.message });
      return;
    }
    if (!data || data.length === 0) {
      setTransfers(prevTransfers);
      toast.error("Transfer already acted on", {
        description: "This transfer was already acted on by another admin.",
      });
      return;
    }
    setTransfers((cur) => cur.filter((x) => x.id !== t.id));
    toast.success("Transfer request denied.");
  };

  const facilityPatients = useMemo(
    () => patients.filter((p) => (p.facility_name ?? "Memorial Hospital") === facility),
    [patients, facility],
  );
  // Active census: strictly patients.status = "Admitted". Matches the
  // nursing / physician / analytics boards so the tile is consistent
  // across the entire app (previously used status !== "discharged"
  // which loosely counted null / pending / cancelled rows too).
  const activePatients = useMemo(
    () => facilityPatients.filter((p) => (p.status ?? "").toString().toLowerCase() === "admitted"),
    [facilityPatients],
  );
  // No-op placeholder — staffing now derives purely from the shift clock
  // (see `rosterCards` below). Kept here to preserve memo ordering for
  // downstream dependent memos.

  // ============ Real-Time 12-hour Shift Rotation ============
  // Recompute the wall-clock shift state every 30s. When the 12h block
  // index rolls forward, fire a handoff toast for every role.
  const lastBlockRef = useRef<number>(shiftTick.block);
  useEffect(() => {
    const tick = () => {
      const s = shiftStateNow();
      setShiftTick(s);
      if (s.block !== lastBlockRef.current) {
        for (const r of STAFF_ROLES) {
          // Relief slot rotates between 1 & 2 each block; the canonical
          // on-duty clinician (slot 0) stays put for system-wide sync.
          const reliefIdx = 1 + (s.block % 2);
          toast(`Shift change · ${r}: ${roster[r][reliefIdx]} queued as next shift.`, {
            className: "bg-slate-100 text-slate-800",
          });
        }
        lastBlockRef.current = s.block;
      }
    };
    const interval = setInterval(tick, 30_000);
    return () => clearInterval(interval);
  }, [roster]);

  // Neither "0" nor "no requests" may stand in for a read that failed.
  const patientsUnknown = !loading && !patientsRead;
  const transfersUnknown = !transfersLoading && !transfersRead;
  const countsError =
    patientsError || pharmError
      ? readFailed(
          patientsError && pharmError
            ? "The patients and the pharmacy count"
            : patientsError
              ? "The patients"
              : "The pharmacy count",
          patientsError ?? pharmError,
        ) + (patientsError && patientsRead ? MAY_BE_OLD : "")
      : null;
  const retryCounts = () => {
    if (patientsError) {
      setLoading(!patientsRead);
      void loadPatients();
    }
    if (pharmError) setPharmAttempt((n) => n + 1);
  };
  const retryTransfers = () => {
    setTransfersLoading(!transfersRead);
    void loadTransfers();
    void loadStuckTransfers();
  };

  // Derive the visible roster: per role, On Duty + Next Shift only.
  const census = activePatients.length;
  const rosterCards = useMemo(() => {
    type Card = {
      key: string;
      role: RoleKey;
      name: string;
      status: "On Duty" | "Next Shift";
      hours: number;
      pay: ReturnType<typeof directoryRate>;
      cap: number;
      load: ReturnType<typeof staffLoad> | null;
    };
    const out: Card[] = [];
    // Slot 0 is always the canonical, system-synced clinician for this
    // facility/role — they stay On Duty so every board (nursing,
    // pharmacy, physician, lab, finance, admin) shows the same name.
    // Relief staff in slots 1 & 2 rotate through the Next Shift card.
    const onIdx = 0;
    const nextIdx = 1 + (shiftTick.block % 2);
    const curHours = shiftTick.hours;
    for (const role of STAFF_ROLES) {
      const cap = ROLE_CAP[role];
      const payOf = (name: string) => directoryRate(staff, { name, role, facility });
      const load = staffLoad(census, cap);
      out.push({
        key: `${role}-on`,
        role,
        name: roster[role][onIdx],
        status: "On Duty",
        hours: curHours,
        pay: payOf(roster[role][onIdx]),
        cap,
        load,
      });
      out.push({
        key: `${role}-next`,
        role,
        name: roster[role][nextIdx],
        status: "Next Shift",
        hours: curHours,
        pay: payOf(roster[role][nextIdx]),
        cap,
        load: null,
      });
    }
    return out;
  }, [roster, shiftTick, census, staff, facility]);

  return (
    <main className="min-h-screen bg-slate-50">
      <BoardHeader
        title={`Admin Workspace: ${admin.name} | ${admin.facility}`}
        badge="Operations · Admin"
        subtitle={`${admin.ward} · Floor census, throughput, and staffing`}
      />

      <section className="mx-auto max-w-[1440px] space-y-4 p-4 md:px-6">
        {/* Metrics */}
        {/* As many equal columns as there are tiles: the cohort tiles come from the published value sets. */}
        <div className="grid grid-cols-1 gap-4 md:auto-cols-fr md:grid-flow-col">
          <div className="relative">
            <KpiTile
              className="h-full"
              value={
                <LoadingValue loading={loading} failed={patientsUnknown}>
                  {activePatients.length}
                </LoadingValue>
              }
              label="Total Active Census"
            />
            <InfoHint
              className="absolute top-4 right-4"
              text={`Facility-scoped count of patients where status = "Admitted" at ${facility}.`}
            />
          </div>
          <div className="relative">
            <KpiTile
              className="h-full"
              value={
                <LoadingValue loading={pharmLoading} failed={pendingPharm === null}>
                  {pendingPharm}
                </LoadingValue>
              }
              label="Pharmacy Bottleneck · Orders Pending Verification"
            />
            <InfoHint
              className="absolute top-4 right-4"
              text={`Medication orders at ${facility} that wait for a pharmacist's verification: the same orders the pharmacy screen lists. Orders on hold for a safety review are not included.`}
            />
          </div>
          <CohortCountsStrip variant="card" facilityName={facility} />
        </div>

        {countsError && <InlineError message={countsError} onRetry={retryCounts} />}

        <FacilityAnalytics
          patients={facilityPatients}
          facility={facility}
          loading={loading}
          failed={patientsUnknown}
        />

        {/* Pending Network Transfer Requests */}
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              📥 Pending Network Transfer Requests
            </h2>
            <span className="text-xs text-slate-500">
              <LoadingValue loading={transfersLoading} failed={transfersUnknown}>
                {facilityTransfers.length}
              </LoadingValue>{" "}
              awaiting review · {facility}
            </span>
          </div>
          <div className="space-y-3 p-5">
            {!transfersLoading && (transfersError ?? stuckError) && (
              <InlineError
                message={`${transfersError ?? stuckError}${transfersError && transfersRead ? MAY_BE_OLD : ""}`}
                onRetry={retryTransfers}
              />
            )}
            {transfersLoading ? (
              <TableSkeleton rows={3} columns={4} />
            ) : transfersUnknown ? null : facilityTransfers.length === 0 ? (
              <EmptyState
                className="border-0 px-0 py-4 [&>p]:max-w-none"
                description={`No pending inter-facility transfer requests for ${facility}.`}
              />
            ) : (
              <ul className="space-y-3">
                {facilityTransfers.map((t) => {
                  const busy = actingOn === t.id;
                  const outside = !IN_NETWORK_FACILITIES.has(t.destination_facility);
                  return (
                    <li
                      key={t.id}
                      className={cn(
                        severityRowVariants({ severity: outside ? "critical" : "none" }),
                        "rounded-lg border border-slate-200 p-4 hover:border-slate-300 transition-colors",
                      )}
                    >
                      <div className="flex items-start justify-between gap-4 flex-wrap">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-slate-900">
                              {t.patient_name}
                            </span>
                            <span className="text-[11px] font-mono text-slate-500">
                              MRN {t.patient_mrn}
                            </span>
                            {outside && <StatusBadge status="critical" label="Outside Network" />}
                          </div>
                          <div className="mt-1 text-xs text-slate-600 flex items-center gap-2 flex-wrap">
                            <span className="font-medium">{t.source_facility}</span>
                            <ArrowRightLeft className="h-3 w-3 text-slate-400" />
                            <span className="font-medium">{t.destination_facility}</span>
                          </div>
                          <div className="mt-1 text-[11px] text-slate-500">
                            Requested by{" "}
                            <span className="font-medium text-slate-700">
                              {t.requesting_physician}
                            </span>
                          </div>
                          {t.reason_for_transfer && (
                            <p className="mt-2 text-xs text-slate-700 bg-slate-50 border border-slate-100 rounded-md px-3 py-2">
                              {t.reason_for_transfer}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            size="sm"
                            disabled={busy || !can("btn_approve_transfer")}
                            onClick={() => approveTransfer(t)}
                            title={
                              can("btn_approve_transfer")
                                ? undefined
                                : "Action disabled — contact admin to activate"
                            }
                            className="bg-teal-fill hover:bg-teal-fill/90 text-white"
                          >
                            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}✅ Approve
                            &amp; Transfer
                          </Button>
                          <InfoHint text="In-network destination: moves the patient's facility_name to the target facility (record preserved). Outside-network destination: PERMANENTLY DELETES the local patient record because the patient is leaving the SPEHR network entirely — this action cannot be undone." />
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || !can("btn_deny_transfer")}
                            onClick={() => denyTransfer(t)}
                            title={
                              can("btn_deny_transfer")
                                ? undefined
                                : "Action disabled — contact admin to activate"
                            }
                            className="border-red-200 text-red-700 hover:bg-red-50"
                          >
                            ❌ Deny
                          </Button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        {/* Stuck / Failed Transfer-Deletions — only rendered when one exists,
            this is the admin-visible fix for the old silent-desync bug
            (a failed delete-worker call used to leave the transfer
            permanently 'Approved' with the patient never actually deleted
            and no way to tell or retry). */}
        {facilityStuckTransfers.length > 0 && (
          <div className="rounded-xl border border-red-300 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-red-100 px-5 py-3">
              <h2 className="text-sm font-semibold text-red-900 flex items-center gap-2">
                ⚠️ Stuck / Failed Transfer Deletions
              </h2>
              <span className="text-xs text-red-700">
                {facilityStuckTransfers.length} need attention · {facility}
              </span>
            </div>
            <div className="p-5">
              <ul className="space-y-3">
                {facilityStuckTransfers.map((t) => {
                  const busy = actingOn === t.id;
                  const deleting = t.status === "Deleting";
                  return (
                    <li
                      key={t.id}
                      className={cn(
                        severityRowVariants({ severity: "critical" }),
                        "rounded-lg border border-slate-200 p-4",
                      )}
                    >
                      <div className="flex items-start justify-between gap-4 flex-wrap">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-slate-900">
                              {t.patient_name}
                            </span>
                            <span className="text-[11px] font-mono text-slate-500">
                              MRN {t.patient_mrn}
                            </span>
                            <StatusBadge
                              status="critical"
                              label={deleting ? "Deleting — never finished" : "Delete Failed"}
                            />
                          </div>
                          <div className="mt-1 text-xs text-slate-600 flex items-center gap-2 flex-wrap">
                            <span className="font-medium">{t.source_facility}</span>
                            <ArrowRightLeft className="h-3 w-3 text-slate-400" />
                            <span className="font-medium">{t.destination_facility}</span>
                          </div>
                          {t.approved_by && (
                            <div className="mt-1 text-[11px] text-slate-500">
                              Approved by{" "}
                              <span className="font-medium text-slate-700">{t.approved_by}</span>
                            </div>
                          )}
                          {t.failure_reason && (
                            <p className="mt-2 text-xs text-red-800 bg-red-50 border border-red-100 rounded-md px-3 py-2 font-mono">
                              {t.failure_reason}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            size="sm"
                            disabled={busy || !can("btn_approve_transfer")}
                            onClick={() => retryStuckTransfer(t)}
                            title={
                              can("btn_approve_transfer")
                                ? undefined
                                : "Action disabled — contact admin to activate"
                            }
                            className="bg-red-600 hover:bg-red-700"
                          >
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <RotateCw className="h-3.5 w-3.5" />
                            )}
                            Retry Delete
                          </Button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        )}

        {/* Active Unit Staffing & Shift Roster */}
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              👥 Simulated Staffing (Demo Data — Not Live)
              <InfoHint
                className="ml-1"
                text="Shift hours and relief names are generated for demo purposes — there is no live shift table behind them. Pay rates come from the staff directory (System Admin → Users), and patient load is the current census against each role's limit. Do not use these numbers for real staffing-safety decisions."
              />
            </h2>
            <span className="text-[11px] text-slate-500">
              3-per-role rotation · {MAX_SHIFT_HOURS}h shifts (simulated)
              <InfoHint
                className="ml-1"
                text="Wall-clock UTC rotation: 3 staff members per role cycle through 12-hour shift blocks aligned to absolute UTC time, so shift changes happen at the same instant network-wide regardless of local timezone. This entire rotation is synthetic — no real shift data drives it."
              />
            </span>
          </div>

          {/* Roster cards */}
          <div className="space-y-3 p-5">
            {staffError && (
              <InlineError message={staffError} onRetry={() => setStaffAttempt((n) => n + 1)} />
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {(hydrated ? rosterCards : []).map((s) => {
                const pct = s.load && s.cap > 0 ? Math.round((s.load.assigned / s.cap) * 100) : 0;
                const onDuty = s.status === "On Duty";
                const hoursRemaining = MAX_SHIFT_HOURS - s.hours;
                return (
                  <div
                    key={s.key}
                    // Dashed border (vs. the solid borders every REAL status
                    // card elsewhere in the app uses) so this synthetic
                    // roster can't be mistaken for live data at a glance,
                    // even if someone misses the header disclaimer.
                    className={`flex h-full flex-col rounded-lg border border-dashed px-4 py-3 transition-colors ${
                      onDuty
                        ? "border-emerald-300 bg-emerald-50/40 hover:border-emerald-400"
                        : "border-slate-300 bg-slate-50/40 hover:border-slate-400"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">{s.name}</span>
                        <span
                          className={`inline-flex rounded-md px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${roleBadgeClass(
                            s.role,
                          )}`}
                        >
                          {s.role}
                        </span>
                      </div>
                      {/* icon marks this as simulated data — same StatusBadge
                          used for real statuses elsewhere, but never without
                          this icon on this panel, so it doesn't read as an
                          authentic live status at a glance. */}
                      <StatusBadge
                        status={onDuty ? "success" : "neutral"}
                        label={s.status}
                        className="shrink-0 whitespace-nowrap"
                        icon={<FlaskConical className="h-3 w-3" aria-label="Simulated" />}
                      />
                    </div>
                    {s.cap > 0 && (
                      <div className="mt-3">
                        <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3 text-xs text-slate-600">
                          <span>
                            {s.load && (loading || patientsUnknown)
                              ? `${loading ? "…" : "—"} of ${loading ? "…" : "—"} patients (limit ${s.cap})`
                              : s.load
                                ? `${s.load.assigned} of ${census} patients (limit ${s.cap})`
                                : `Queued for next shift`}
                          </span>
                          <span className="flex items-center gap-2 whitespace-nowrap font-medium tabular-nums text-slate-700">
                            {onDuty ? (
                              <span
                                className={`tabular-nums ${
                                  s.hours >= 11
                                    ? "text-red-600 font-semibold"
                                    : s.hours >= 9
                                      ? "text-amber-600"
                                      : "text-slate-500"
                                }`}
                                title="Hours worked this shift"
                              >
                                ⏱ {formatShiftHours(s.hours)} / {MAX_SHIFT_HOURS}h
                              </span>
                            ) : (
                              <span
                                className="text-sky-700 tabular-nums"
                                title="Hours until shift change"
                              >
                                starts in {formatShiftHours(hoursRemaining)}
                              </span>
                            )}
                            {onDuty && patientsRead && <span>{pct}%</span>}
                          </span>
                        </div>
                        {onDuty && patientsRead && (
                          <Progress
                            value={pct}
                            aria-label={`${s.name}: patient load against the limit of ${s.cap}`}
                          />
                        )}
                        {s.load && s.load.beyond > 0 && (
                          <div className="mt-1 text-[11px] text-amber-700">
                            {s.load.beyond} more need cover: this census takes {s.load.needed}{" "}
                            {s.role} at 1 to {s.cap}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="mt-auto pt-2 text-[11px] text-slate-500">
                      {s.pay
                        ? `$${s.pay.rate}/hr${s.pay.basis === "role" ? " (facility rate for the role)" : ""}`
                        : staffLoading
                          ? "Reading the rate…"
                          : staffError
                            ? "Rate could not be read"
                            : "Rate not on file"}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>
      <section className="mx-auto max-w-[1440px] px-4 pb-8 pt-2 md:px-6">
        <PatientFlowCensusLog />
      </section>
    </main>
  );
}

function FacilityAnalytics({
  patients,
  facility,
  loading,
  failed,
}: {
  patients: Patient[];
  facility: string;
  loading: boolean;
  /** The patients were never read, so no number of them is known. */
  failed: boolean;
}) {
  const totals = useMemo(() => encounterCounts(patients, Date.now()), [patients]);

  const chartData = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of patients) {
      if ((p.status ?? "").toLowerCase() !== "admitted") continue;
      const k = p.assigned_department?.trim() || "Not assigned";
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([department, count]) => ({ department, count }))
      .sort((a, b) => b.count - a.count || a.department.localeCompare(b.department));
  }, [patients]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pt-2">
        <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-slate-500">
          📊 Analytics Overview — {facility}
        </h2>
        <span className="text-[11px] text-slate-500">Scoped to selected facility</span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <KpiTile
          value={
            <LoadingValue loading={loading} failed={failed}>
              {totals.admissions.toLocaleString("en-US")}
            </LoadingValue>
          }
          label={`Admissions, last ${DATA_WINDOW_HOURS} h`}
        />
        <KpiTile
          value={
            <LoadingValue loading={loading} failed={failed}>
              {totals.admitted.toLocaleString("en-US")}
            </LoadingValue>
          }
          label="Currently Admitted"
        />
        <KpiTile
          value={
            <LoadingValue loading={loading} failed={failed}>
              {totals.discharges.toLocaleString("en-US")}
            </LoadingValue>
          }
          label={`Discharges, last ${DATA_WINDOW_HOURS} h`}
        />
      </div>

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-100 px-5 py-3">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
              Department Mix
            </div>
            <div className="text-sm font-semibold text-slate-900">
              Active Census by Department — {facility}
            </div>
          </div>
          <div className="text-[11px] text-slate-500">
            {loading ? "loading…" : `${failed ? "—" : totals.admitted} active`}
          </div>
        </div>
        {failed ? (
          <p className="px-5 py-8 text-center text-[max(0.8125rem,11px)] text-slate-500">
            The departments are shown once the patients can be read.
          </p>
        ) : (
          <div className="px-3 py-4" style={{ height: Math.max(160, chartData.length * 28 + 70) }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={chartData}
                layout="vertical"
                margin={{ top: 10, right: 20, left: 0, bottom: 10 }}
              >
                <CartesianGrid strokeDasharray="2 3" stroke="#e2e8f0" horizontal={false} />
                <XAxis
                  type="number"
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: "#475569" }}
                  axisLine={{ stroke: "#cbd5e1" }}
                  tickLine={false}
                />
                <YAxis
                  type="category"
                  dataKey="department"
                  width={190}
                  interval={0}
                  tick={{ fontSize: 11, fill: "#475569" }}
                  axisLine={{ stroke: "#cbd5e1" }}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: "rgba(13,148,136,0.06)" }}
                  contentStyle={{
                    fontSize: 12,
                    borderRadius: 6,
                    border: "1px solid #cbd5e1",
                    boxShadow: "0 4px 12px rgba(15,23,42,0.08)",
                  }}
                  formatter={(v: number) => [v, "Active"]}
                />
                <Bar dataKey="count" fill="#0d9488" radius={[0, 3, 3, 0]} maxBarSize={18} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </div>
  );
}
