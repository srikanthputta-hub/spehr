import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Pill, FlaskConical, Scan, ArrowRight } from "lucide-react";
import { BoardHeader } from "@/components/BoardShell";
import { ModuleRibbon } from "@/components/ClinicalShell";
import { supabase } from "@/integrations/supabase/client";
import { useFacility } from "@/lib/facility-context";
import { KpiTile } from "@/components/common/KpiTile";
import { InlineError } from "@/components/common/InlineError";
import { LoadingValue } from "@/components/common/LoadingSkeleton";
import { pageTitle } from "@/lib/page-title";
import { countError, readFailed } from "@/lib/read-error";
import { LAB_STATUSES, MED_STATUSES, RAD_STATUSES } from "@/lib/order-status";

export const Route = createFileRoute("/ancillary-services")({
  head: () => ({
    meta: [
      { title: pageTitle("Ancillary Services") },
      {
        name: "description",
        content:
          "Unified ancillary services hub — Pharmacy, Laboratory, and Radiology workspaces for the active facility.",
      },
    ],
  }),
  component: AncillaryHub,
});

type Counts = {
  pharmacyPending: number;
  pharmacyGiven: number;
  labPending: number;
  labResulted: number;
  radPending: number;
  radReported: number;
};

const EMPTY: Counts = {
  pharmacyPending: 0,
  pharmacyGiven: 0,
  labPending: 0,
  labResulted: 0,
  radPending: 0,
  radReported: 0,
};

function AncillaryHub() {
  const { facility } = useFacility();
  const [counts, setCounts] = useState<Counts>(EMPTY);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // The counts of the facility chosen before are not this one's.
  useEffect(() => {
    setState("loading");
  }, [facility]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const [pharmPending, pharmGiven, labPend, labRes, radPend, radRep] = await Promise.all([
        supabase
          .from("medication_orders")
          .select("id", { count: "exact", head: true })
          .eq("facility_name", facility)
          .in("status", [...MED_STATUSES.waiting]),
        supabase
          .from("medication_orders")
          .select("id", { count: "exact", head: true })
          .eq("facility_name", facility)
          .in("status", [...MED_STATUSES.given]),
        supabase
          .from("lab_orders")
          .select("id", { count: "exact", head: true })
          .eq("facility_name", facility)
          .in("status", [...LAB_STATUSES.waiting, ...LAB_STATUSES.active]),
        supabase
          .from("lab_orders")
          .select("id", { count: "exact", head: true })
          .eq("facility_name", facility)
          .in("status", [...LAB_STATUSES.resulted]),
        supabase
          .from("radiology_orders")
          .select("id", { count: "exact", head: true })
          .eq("facility_name", facility)
          .in("status", [...RAD_STATUSES.waiting]),
        supabase
          .from("radiology_orders")
          .select("id", { count: "exact", head: true })
          .eq("facility_name", facility)
          .in("status", [...RAD_STATUSES.resulted]),
      ]);
      if (!active) return;
      // A count that could not be read is not zero.
      const failed = [pharmPending, pharmGiven, labPend, labRes, radPend, radRep]
        .map(countError)
        .find(Boolean);
      setError(failed ? readFailed("The counts", failed) : null);
      setState(failed ? "failed" : "ready");
      if (failed) return;
      setCounts({
        pharmacyPending: pharmPending.count ?? 0,
        pharmacyGiven: pharmGiven.count ?? 0,
        labPending: labPend.count ?? 0,
        labResulted: labRes.count ?? 0,
        radPending: radPend.count ?? 0,
        radReported: radRep.count ?? 0,
      });
    };
    load();
    const iv = setInterval(load, 12000);
    const channel = supabase
      .channel(`ancillary-hub-${facility}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "medication_orders" }, load)
      .on("postgres_changes", { event: "*", schema: "public", table: "lab_orders" }, load)
      .on("postgres_changes", { event: "*", schema: "public", table: "radiology_orders" }, load)
      .subscribe();
    return () => {
      active = false;
      clearInterval(iv);
      supabase.removeChannel(channel);
    };
  }, [facility, attempt]);

  const count = (n: number) => (
    <LoadingValue loading={state === "loading"} failed={state === "failed"}>
      {n}
    </LoadingValue>
  );

  return (
    <main className="min-h-screen bg-slate-50">
      <BoardHeader
        title={`Clinical Ancillary Services | ${facility}`}
        subtitle="Pharmacy · Laboratory · Radiology"
        badge="Ancillary Services"
      />
      <ModuleRibbon
        module="ANC"
        context={`${facility} · Ancillary Services Hub`}
        stats={[
          {
            label: "Rx Pending",
            value: count(counts.pharmacyPending),
            tone: state !== "ready" ? "default" : counts.pharmacyPending > 0 ? "warn" : "good",
          },
          {
            label: "Lab Pending",
            value: count(counts.labPending),
            tone: state !== "ready" ? "default" : counts.labPending > 0 ? "warn" : "good",
          },
          {
            label: "Rad Pending",
            value: count(counts.radPending),
            tone: state !== "ready" ? "default" : counts.radPending > 0 ? "warn" : "good",
          },
          { label: "Mode", value: "Unified" },
        ]}
      />
      <section className="p-4 md:p-6">
        {state === "failed" && (
          <div className="mb-4">
            <InlineError
              message={error!}
              onRetry={() => {
                setState("loading");
                setAttempt((n) => n + 1);
              }}
            />
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <TileCard
            to="/pharmacy-queue"
            title="Pharmacy"
            subtitle="Order verification & dispensing"
            icon={<Pill className="h-6 w-6" />}
            accent="teal"
            pending={count(counts.pharmacyPending)}
            done={count(counts.pharmacyGiven)}
            doneLabel="Administered"
          />
          <TileCard
            to="/lab-board"
            title="Laboratory"
            subtitle="Specimen results & verification"
            icon={<FlaskConical className="h-6 w-6" />}
            accent="blue"
            pending={count(counts.labPending)}
            done={count(counts.labResulted)}
            doneLabel="Resulted"
          />
          <TileCard
            to="/radiology-board"
            title="Radiology"
            subtitle="Imaging orders & reports"
            icon={<Scan className="h-6 w-6" />}
            accent="amber"
            pending={count(counts.radPending)}
            done={count(counts.radReported)}
            doneLabel="Reported"
          />
        </div>

        <p className="mt-6 text-xs text-slate-500 text-center">
          One roster · one facility selector · three ancillary services. Facility selection is
          shared with every sub-dashboard.
        </p>
      </section>
    </main>
  );
}

type Accent = "teal" | "blue" | "amber";

const ACCENT: Record<
  Accent,
  { iconBg: string; iconFg: string; ring: string; border: string; badge: string }
> = {
  teal: {
    iconBg: "bg-teal/15",
    iconFg: "text-teal",
    ring: "hover:ring-teal/40",
    border: "border-l-4 border-l-teal",
    badge: "bg-teal/10 text-teal ring-1 ring-teal/25",
  },
  blue: {
    iconBg: "bg-indigo-100",
    iconFg: "text-indigo-700",
    ring: "hover:ring-indigo-400/40",
    border: "border-l-4 border-l-indigo-500",
    badge: "bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200",
  },
  amber: {
    iconBg: "bg-amber-100",
    iconFg: "text-amber-700",
    ring: "hover:ring-amber-400/40",
    border: "border-l-4 border-l-amber-500",
    badge: "bg-amber-50 text-amber-800 ring-1 ring-amber-200",
  },
};

function TileCard({
  to,
  title,
  subtitle,
  icon,
  accent,
  pending,
  done,
  doneLabel,
}: {
  to: string;
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  accent: Accent;
  pending: React.ReactNode;
  done: React.ReactNode;
  doneLabel: string;
}) {
  const a = ACCENT[accent];
  return (
    <Link
      to={to}
      className={`group block rounded-xl border border-slate-200 bg-white shadow-sm ${a.border} hover:shadow-md hover:ring-2 ${a.ring} transition p-5`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className={`grid place-items-center h-11 w-11 rounded-lg ${a.iconBg} ${a.iconFg}`}>
            {icon}
          </span>
          <div>
            <div className="text-sm font-bold uppercase tracking-[0.16em] text-slate-900">
              {title}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">{subtitle}</div>
          </div>
        </div>
        <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-slate-400 group-hover:text-slate-700 transition" />
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3">
        <KpiTile value={pending} label="Pending" />
        <KpiTile value={done} label={doneLabel} />
      </div>

      <div className="mt-4 flex">
        <span
          className={`inline-flex items-center rounded-md px-2 py-1 text-[10px] font-bold uppercase tracking-wider ${a.badge}`}
        >
          Open Workspace
        </span>
      </div>
    </Link>
  );
}
