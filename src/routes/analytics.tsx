import { ClientOnly, createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { BoardHeader } from "@/components/BoardShell";
import { Search } from "lucide-react";
import { PopulationHealth } from "@/components/admin/PopulationHealth";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { parseNetworkSearch } from "@/lib/network-dashboard-search";
import { useVisibilityRefetch } from "@/hooks/useVisibilityRefetch";
import { StatusBadge } from "@/components/common/StatusBadge";
import { InlineError } from "@/components/common/InlineError";
import { EmptyState } from "@/components/common/EmptyState";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { titleHead } from "@/lib/page-title";
import { readFailed } from "@/lib/read-error";
import { formatDateTime } from "@/lib/format";

// Lazy: the dashboard brings the chart library, which nothing else on System Admin needs.
const NetworkDashboard = lazy(() => import("@/components/network-dashboard/NetworkDashboard"));

const POLL_INTERVAL_MS = 30_000;
/** The live feed shows the newest 150 rows, so that is all it asks for. */
const FEED_ROWS = 150;

export const Route = createFileRoute("/analytics")({
  head: titleHead("Network Analytics"),
  validateSearch: parseNetworkSearch,
  component: AnalyticsPage,
});

type Patient = {
  id: string;
  mrn: string | null;
  name: string | null;
  first_name: string | null;
  last_name: string | null;
  status: string | null;
  facility_name: string | null;
  chief_complaint: string | null;
  admission_time: string | null;
};

function fullName(p: Patient) {
  return p.name || [p.first_name, p.last_name].filter(Boolean).join(" ") || "Unknown";
}

export function AnalyticsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());

  const load = async () => {
    const { data, error } = await fetchWithTimeout(
      async () => {
        const res = await supabase
          .from("patients")
          .select(
            "id, mrn, name, first_name, last_name, status, facility_name, chief_complaint, admission_time",
          )
          .order("admission_time", { ascending: false })
          .limit(FEED_ROWS);
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    );
    setError(error ? error.message : null);
    setLoading(false);
    if (error) return;
    setPatients((data as Patient[]) ?? []);
    setLastUpdated(Date.now());
  };

  useEffect(() => {
    load();
    const t = setInterval(load, POLL_INTERVAL_MS);
    return () => clearInterval(t);
  }, []);

  useVisibilityRefetch(load);

  useEffect(() => {
    const id = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const feed = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    let rows = patients;
    if (term) {
      rows = rows.filter((p) => {
        const name = fullName(p).toLowerCase();
        const mrn = (p.mrn ?? "").toLowerCase();
        const complaint = (p.chief_complaint ?? "").toLowerCase();
        const facility = (p.facility_name ?? "").toLowerCase();
        return (
          name.includes(term) ||
          mrn.includes(term) ||
          complaint.includes(term) ||
          facility.includes(term)
        );
      });
    }
    return rows;
  }, [patients, searchTerm]);

  const Wrapper = embedded ? "div" : "main";
  return (
    <Wrapper className={embedded ? "bg-slate-50" : "min-h-screen bg-slate-50"}>
      {!embedded && (
        <BoardHeader
          title="Global Network Analytics"
          subtitle="Real-time admission, census, and facility load telemetry"
          badge="Analytics"
        />
      )}

      <section className="mx-auto max-w-[1680px] space-y-6 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CohortCountsStrip />
          <Link
            to="/nursing-board"
            className="ml-auto inline-flex min-h-10 items-center text-xs text-slate-500 underline-offset-2 hover:text-slate-900 hover:underline md:min-h-0"
          >
            ← Back to Floor Board
          </Link>
        </div>

        <ClientOnly fallback={<DashboardFallback />}>
          <Suspense fallback={<DashboardFallback />}>
            <NetworkDashboard />
          </Suspense>
        </ClientOnly>

        <PopulationHealth />

        {/* Live Feed */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-100 px-5 py-3">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                Live Feed
              </div>
              <div className="text-sm font-semibold text-slate-900">
                Global Real-Time Admissions
              </div>
            </div>
            <div className="flex items-center gap-2 text-[11px] tabular-nums text-slate-500">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              {lastUpdated
                ? `Updated ${Math.max(0, Math.round((nowTs - lastUpdated) / 1000))}s ago · every ${POLL_INTERVAL_MS / 1000}s`
                : `Updating every ${POLL_INTERVAL_MS / 1000}s`}
            </div>
          </div>
          <div className="px-5 py-3 border-b border-slate-100">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search by patient, MRN, complaint, or facility…"
                className="w-full rounded-md border border-slate-300 bg-white h-9 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400"
              />
            </div>
          </div>
          {error && (
            <div className="px-5 py-3">
              <InlineError
                message={
                  readFailed("The admissions", error) +
                  (lastUpdated ? " What is shown may be out of date." : "")
                }
                onRetry={() => {
                  setLoading(true);
                  void load();
                }}
              />
            </div>
          )}
          {!(error && patients.length === 0) && (
            <div className="max-h-[480px] overflow-auto">
              <table className="w-full min-w-[860px] text-[max(0.78125rem,11px)] [&_:is(th,td):first-child]:pl-5 [&_:is(th,td):last-child]:pr-5">
                <thead className="bg-slate-50 text-[10px] uppercase tracking-[0.14em] text-slate-500 sticky top-0">
                  <tr className="border-b border-slate-200">
                    <th className="text-left px-4 py-2 font-semibold">Timestamp</th>
                    <th className="text-left px-4 py-2 font-semibold">MRN</th>
                    <th className="text-left px-4 py-2 font-semibold">Patient</th>
                    <th className="text-left px-4 py-2 font-semibold">Chief Complaint</th>
                    <th className="text-left px-4 py-2 font-semibold">Facility</th>
                    <th className="text-left px-4 py-2 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading && feed.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-3">
                        <TableSkeleton rows={5} columns={6} />
                      </td>
                    </tr>
                  )}
                  {!loading && feed.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-4">
                        <EmptyState
                          className="border-0"
                          description={
                            searchTerm.trim()
                              ? `No recent admission matches “${searchTerm.trim()}”.`
                              : "No recent admissions across the network in this window."
                          }
                        />
                      </td>
                    </tr>
                  )}
                  {feed.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2 tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTime(p.admission_time)}
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap font-mono text-slate-900">
                        {p.mrn ?? "—"}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 font-medium text-slate-900">
                        {fullName(p)}
                      </td>
                      <td className="px-4 py-2 text-slate-700">{p.chief_complaint ?? "—"}</td>
                      <td className="px-4 py-2 whitespace-nowrap text-slate-700">
                        {p.facility_name ?? "—"}
                      </td>
                      <td className="px-4 py-2">
                        <StatusBadge
                          status={
                            p.status === "Admitted"
                              ? "success"
                              : p.status === "Discharged"
                                ? "neutral"
                                : "warning"
                          }
                          label={p.status ?? "Unknown"}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </Wrapper>
  );
}

function DashboardFallback() {
  return (
    <div className="grid min-h-[720px] place-items-center rounded-xl bg-slate-100 text-sm text-slate-500">
      Loading dashboard…
    </div>
  );
}
