import { createFileRoute, useHydrated } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { BoardHeader } from "@/components/BoardShell";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Loader2, Inbox, Check, X, ArrowRightLeft, FlaskConical, RotateCw } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { Progress } from "@/components/ui/progress";
import {
  useFacility,
  useActiveStaff,
  STAFF_BY_FACILITY,
  type Facility,
  type StaffRole,
} from "@/lib/facility-context";
import { PatientFlowCensusLog } from "@/components/PatientFlowCensusLog";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { fetchWithTimeout } from "@/lib/async-timeout";
import { transferDeletePatientViaWorker } from "@/lib/transfer-delete-patient";
import { InfoHint } from "@/components/ui/info-hint";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { StatusBadge } from "@/components/common/StatusBadge";
import { KpiTile } from "@/components/common/KpiTile";
import { EmptyState } from "@/components/common/EmptyState";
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
import { IN_NETWORK_FACILITIES_LIST } from "../../supabase/functions/_shared/in-network-facilities";
import { titleHead } from "@/lib/page-title";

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
  chief_complaint?: string | null;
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
      "id,mrn,name,first_name,last_name,room,code_status,hr,spo2,facility_name,status,chief_complaint,admission_time,discharge_time",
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

// Roles mirror the system-wide ordering (RN → MD → PharmD → Lab → Admin → Finance)
// so the Active Unit Staffing & Shift Roster reflects the exact clinicians
// signed in for each role at each facility (canonical names come from
// STAFF_BY_FACILITY — same source of truth used by every board header).
type RoleKey = StaffRole;
const STAFF_ROLES: readonly RoleKey[] = ["RN", "MD", "PharmD", "Lab", "Admin", "Finance"] as const;

const ROLE_SUFFIX: Record<RoleKey, string> = {
  RN: ", RN",
  MD: ", MD",
  PharmD: ", PharmD",
  Lab: ", CLT",
  Admin: ", Admin",
  Finance: ", CPA",
  Reception: "",
  Rad: ", MD",
};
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

// Deterministic per-facility name pool keeps each hospital's roster
// consistent across reloads (no random churn between renders).
const NAME_POOL: Array<[string, string]> = [
  ["Sarah", "Jenkins"],
  ["Marcus", "Patel"],
  ["Elena", "Rostova"],
  ["David", "Okafor"],
  ["Aisha", "Bauer"],
  ["Hiro", "Quintero"],
  ["Nadia", "Mendez"],
  ["Owen", "Sullivan"],
  ["Priya", "Reyes"],
  ["Felix", "Carter"],
  ["Grace", "Holloway"],
  ["Jonah", "Brennan"],
  ["Kira", "Tanaka"],
  ["Leon", "Ortiz"],
  ["Mira", "Singh"],
  ["Noor", "Adler"],
  ["Otis", "Bishop"],
  ["Rhea", "Costa"],
] as const as Array<[string, string]>;

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return h;
}

function buildRoster(facility: string): Record<RoleKey, string[]> {
  // Slot 0 of every role is the canonical on-duty clinician for this facility
  // (pulled from STAFF_BY_FACILITY — the same record the rest of the system
  // uses on every board). Slots 1 & 2 are deterministically seeded relief
  // staff so Next Shift / Resting names are stable across reloads.
  const seed = hashString(facility || "default");
  const pool = [...NAME_POOL];
  // Fisher–Yates with seeded LCG so the same facility always yields the
  // same shuffle (no rotation just from re-mounting the page).
  let s = seed || 1;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const facilityStaff = STAFF_BY_FACILITY[facility as Facility];
  const out = {} as Record<RoleKey, string[]>;
  let idx = 0;
  for (const role of STAFF_ROLES) {
    const canonical = facilityStaff?.[role]?.name;
    const names: string[] = [];
    // Slot 0 = the real, system-synced staff member for this role/facility.
    names.push(
      canonical ??
        `${pool[idx % pool.length][0]} ${pool[idx % pool.length][1]}${ROLE_SUFFIX[role]}`,
    );
    // Slots 1 & 2 = relief pool for Next Shift / Resting.
    for (let k = 0; k < 2; k++) {
      const [f, l] = pool[idx++ % pool.length];
      names.push(`${f} ${l}${ROLE_SUFFIX[role]}`);
    }
    out[role] = names;
  }
  return out;
}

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
  const [pendingPharm, setPendingPharm] = useState(0);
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
  useEffect(() => {
    let cancelled = false;
    void supabase
      .from("hospital_staff")
      .select("name,role,facility_name,hourly_rate")
      .eq("facility_name", facility)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) toast.error("Could not load pay rates", { description: error.message });
        setStaff(data ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [facility]);

  const [transfers, setTransfers] = useState<TransferRequest[]>([]);
  const [transfersLoading, setTransfersLoading] = useState(true);
  const [stuckTransfers, setStuckTransfers] = useState<TransferRequest[]>([]);
  const [actingOn, setActingOn] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const { data, error } = await fetchWithTimeout(
        async () => {
          const res = await queryPatients();
          return { data: res.data, error: res.error };
        },
        { data: [], error: null },
      );
      if (error) toast.error(error.message);
      else setPatients((data ?? []) as Patient[]);
      setLoading(false);
    })();
  }, []);

  // Pharmacy Bottleneck — facility-scoped. `medication_orders.facility_name`
  // IS populated (previously this count queried PENDING_PHARMACY orders
  // network-wide while claiming in its tooltip to be scoped to the current
  // facility — a false claim). Refetches whenever the facility switches so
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
            .eq("status", "PENDING_PHARMACY");
          return { count: res.count, error: res.error };
        },
        { count: 0, error: null },
      );
      if (cancelled) return;
      if (!error) setPendingPharm(count ?? 0);
      setPharmLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [facility]);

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
      { data: [], error: null },
    );
    if (error) toast.error(error.message);
    else setTransfers((data ?? []) as TransferRequest[]);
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
      { data: [], error: null },
    );
    if (!error) setStuckTransfers((data ?? []) as TransferRequest[]);
  };

  const reloadPatients = async () => {
    const { data, error } = await queryPatients();
    if (!error) setPatients((data ?? []) as Patient[]);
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
      await Promise.all([reloadPatients(), loadStuckTransfers()]);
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
      await reloadPatients();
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

      <section className="p-6 space-y-6 max-w-7xl mx-auto">
        {/* Metrics */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="relative">
            <KpiTile value={loading ? "…" : activePatients.length} label="Total Active Census" />
            <InfoHint
              className="absolute top-4 right-4"
              text={`Facility-scoped count of patients where status = "Admitted" at ${facility}.`}
            />
          </div>
          <div className="relative">
            <KpiTile
              value={pharmLoading ? "…" : pendingPharm}
              label="Pharmacy Bottleneck · Orders Pending Verification"
            />
            <InfoHint
              className="absolute top-4 right-4"
              text={`Orders at ${facility} (facility_name = "${facility}") with status = "PENDING_PHARMACY". PENDING_VERIFICATION and HELD_SAFETY_REVIEW orders are NOT included in this count.`}
            />
          </div>
          <CohortCountsStrip variant="card" facilityName={facility} />
        </div>

        <FacilityAnalytics patients={facilityPatients} facility={facility} loading={loading} />

        {/* Pending Network Transfer Requests */}
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Inbox className="h-4 w-4 text-navy-ink" />
              📥 Pending Network Transfer Requests
            </h2>
            <span className="text-xs text-slate-500">
              {facilityTransfers.length} awaiting review · {facility}
            </span>
          </div>
          <div className="p-5">
            {transfersLoading ? (
              <TableSkeleton rows={3} columns={4} />
            ) : facilityTransfers.length === 0 ? (
              <EmptyState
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
                        <div className="flex items-center gap-2 shrink-0">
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
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            ✅ Approve &amp; Transfer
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
                            <X className="h-3.5 w-3.5" />❌ Deny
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
                <X className="h-4 w-4 text-red-700" />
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
                        <div className="flex items-center gap-2 shrink-0">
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
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              👥 Simulated Staffing (Demo Data — Not Live)
              <InfoHint
                className="ml-1"
                text="Shift hours and relief names are generated for demo purposes — there is no live shift table behind them. Pay rates come from the staff directory (System Admin → Users), and patient load is the current census against each role's limit. Do not use these numbers for real staffing-safety decisions."
              />
            </h2>
            <span className="text-[11px] text-slate-500 font-mono">
              3-per-role rotation · {MAX_SHIFT_HOURS}h shifts (simulated)
              <InfoHint
                className="ml-1"
                text="Wall-clock UTC rotation: 3 staff members per role cycle through 12-hour shift blocks aligned to absolute UTC time, so shift changes happen at the same instant network-wide regardless of local timezone. This entire rotation is synthetic — no real shift data drives it."
              />
            </span>
          </div>

          {/* Roster cards */}
          <div className="p-5">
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
                    className={`rounded-lg border border-dashed p-4 transition-colors ${
                      onDuty
                        ? "border-emerald-300 bg-emerald-50/40 hover:border-emerald-400"
                        : "border-slate-300 bg-slate-50/40 hover:border-slate-400"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 flex-wrap">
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
                        icon={<FlaskConical className="h-3 w-3" aria-label="Simulated" />}
                      />
                    </div>
                    {s.cap > 0 && (
                      <div className="mt-3">
                        <div className="flex items-center justify-between text-xs text-slate-600 mb-1">
                          <span>
                            {s.load
                              ? `${s.load.assigned} of ${census} patients (limit ${s.cap})`
                              : `Queued for next shift`}
                          </span>
                          <span className="font-medium text-slate-700 flex items-center gap-2">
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
                            {onDuty && <span>{pct}%</span>}
                          </span>
                        </div>
                        {onDuty && (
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
                    <div className="mt-2 text-[11px] text-slate-500">
                      {s.pay
                        ? `$${s.pay.rate}/hr${s.pay.basis === "role" ? " (facility rate for the role)" : ""}`
                        : "Rate not on file"}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>
      <section className="max-w-[1400px] mx-auto px-6 pb-10">
        <PatientFlowCensusLog />
      </section>
    </main>
  );
}

function FacilityAnalytics({
  patients,
  facility,
  loading,
}: {
  patients: Patient[];
  facility: string;
  loading: boolean;
}) {
  const totals = useMemo(() => encounterCounts(patients, Date.now()), [patients]);

  const chartData = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of patients) {
      if ((p.status ?? "").toLowerCase() !== "admitted") continue;
      const k = (p.chief_complaint ?? "Unspecified").trim() || "Unspecified";
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([complaint, count]) => ({ complaint, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
  }, [patients]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-slate-500">
          📊 Analytics Overview — {facility}
        </h2>
        <span className="text-[11px] text-slate-500 font-mono">Scoped to selected facility</span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <KpiTile
          value={
            <LoadingValue loading={loading}>
              {totals.admissions.toLocaleString("en-US")}
            </LoadingValue>
          }
          label={`Admissions, last ${DATA_WINDOW_HOURS} h`}
        />
        <KpiTile
          value={
            <LoadingValue loading={loading}>{totals.admitted.toLocaleString("en-US")}</LoadingValue>
          }
          label="Currently Admitted"
        />
        <KpiTile
          value={
            <LoadingValue loading={loading}>
              {totals.discharges.toLocaleString("en-US")}
            </LoadingValue>
          }
          label={`Discharges, last ${DATA_WINDOW_HOURS} h`}
        />
      </div>

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
              Acuity Mix
            </div>
            <div className="text-sm font-semibold text-slate-900">
              Active Census by Chief Complaint — {facility}
            </div>
          </div>
          <div className="text-[11px] text-slate-500 font-mono">
            {loading ? "loading…" : `${totals.admitted} active`}
          </div>
        </div>
        <div className="h-72 px-3 py-4">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 10 }}>
              <CartesianGrid strokeDasharray="2 3" stroke="#e2e8f0" vertical={false} />
              <XAxis
                dataKey="complaint"
                tick={{ fontSize: 11, fill: "#475569" }}
                axisLine={{ stroke: "#cbd5e1" }}
                tickLine={false}
                interval={0}
                angle={-15}
                textAnchor="end"
                height={60}
              />
              <YAxis
                allowDecimals={false}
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
              <Bar dataKey="count" fill="#0d9488" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
