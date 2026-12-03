import { useCallback, useEffect, useState } from "react";
import { Activity } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { ageLabel } from "@/components/admin/dictionary/packet-ui";

/** Log actions the VSAC discovery pass writes; the newest one is "the last VSAC search outcome". */
export const VSAC_SEARCH_ACTIONS = [
  "vsac_error",
  "vsac_no_match",
  "vsac_auto_staged",
  "vsac_auto_previewed",
  "vsac_already_in_library",
  "vsac_publication_detected",
  "vsac_staged_resolved",
  "vsac_stage_withdrawn",
] as const;

/** Statuses worth a number of their own in the strip, in display order. */
export const HEALTH_STATUSES = [
  "pending",
  "awaiting_steward",
  "clarification_needed",
  "sent_to_vsac",
  "ready_to_import",
  "resolved",
  "superseded",
] as const;

export type EngineHealth = {
  counts: Record<string, number>;
  total: number;
  lastCycle: { run_at: string; message: string; action: string | null } | null;
  lastVsac: { run_at: string; message: string; action: string | null } | null;
  vsacErrors7d: number | null;
};

export function tallyStatuses(rows: Array<{ status: string | null }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) {
    const k = r.status ?? "pending";
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

async function loadHealth(): Promise<EngineHealth> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [reqs, lastCycle, lastVsac, errs] = await Promise.all([
    supabase.from("terminology_requests").select("status").limit(5000),
    supabase
      .from("auto_terminologist_log")
      .select("run_at, message, action")
      .order("run_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("auto_terminologist_log")
      .select("run_at, message, action")
      .in("action", [...VSAC_SEARCH_ACTIONS])
      .order("run_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("auto_terminologist_log")
      .select("id", { count: "exact", head: true })
      .eq("action", "vsac_error")
      .gte("run_at", since),
  ]);
  if (reqs.error) throw new Error(reqs.error.message);
  const rows = (reqs.data ?? []) as Array<{ status: string | null }>;
  return {
    counts: tallyStatuses(rows),
    total: rows.length,
    lastCycle: lastCycle.data ?? null,
    lastVsac: lastVsac.data ?? null,
    vsacErrors7d: errs.error ? null : (errs.count ?? 0),
  };
}

export function EngineHealthStrip() {
  const [health, setHealth] = useState<EngineHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setHealth(await loadHealth());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 60_000);
    return () => clearInterval(id);
  }, [load]);

  return (
    <section
      aria-labelledby="engine-health-heading"
      data-testid="engine-health"
      className="rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-3"
    >
      <h3
        id="engine-health-heading"
        className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500"
      >
        <Activity className="h-3.5 w-3.5" aria-hidden />
        Engine health
      </h3>
      {loading && !health ? (
        <p className="text-xs text-slate-500" data-testid="engine-health-loading">
          Loading engine health…
        </p>
      ) : error && !health ? (
        <p role="alert" className="text-xs text-red-700" data-testid="engine-health-error">
          Could not read engine health: {error}
        </p>
      ) : health ? (
        <div className="grid gap-3 text-xs sm:grid-cols-2">
          <div>
            <h4 className="font-semibold text-slate-700">Requests by status ({health.total})</h4>
            <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1" data-testid="engine-health-counts">
              {HEALTH_STATUSES.map((s) => (
                <div key={s} className="flex items-baseline gap-1">
                  <dt className="text-slate-600">{s}</dt>
                  <dd className="font-semibold text-slate-900" data-status={s}>
                    {health.counts[s] ?? 0}
                  </dd>
                </div>
              ))}
              {Object.entries(health.counts)
                .filter(([k]) => !(HEALTH_STATUSES as readonly string[]).includes(k))
                .map(([k, v]) => (
                  <div key={k} className="flex items-baseline gap-1">
                    <dt className="text-slate-600">{k}</dt>
                    <dd className="font-semibold text-slate-900" data-status={k}>
                      {v}
                    </dd>
                  </div>
                ))}
            </dl>
          </div>
          <div className="space-y-1">
            <p data-testid="engine-health-last-vsac">
              <span className="font-semibold text-slate-700">Last VSAC search outcome: </span>
              {health.lastVsac ? (
                <span
                  className={
                    health.lastVsac.action === "vsac_error" ? "text-red-700" : "text-slate-700"
                  }
                >
                  {health.lastVsac.action} · {ageLabel(health.lastVsac.run_at)} —{" "}
                  {health.lastVsac.message}
                </span>
              ) : (
                <span className="text-slate-500">none recorded yet</span>
              )}
            </p>
            <p data-testid="engine-health-errors">
              <span className="font-semibold text-slate-700">VSAC errors, last 7 days: </span>
              {health.vsacErrors7d == null ? (
                <span className="text-slate-500">unavailable</span>
              ) : (
                <span
                  className={
                    health.vsacErrors7d > 0 ? "font-semibold text-red-700" : "text-emerald-700"
                  }
                >
                  {health.vsacErrors7d}
                </span>
              )}
            </p>
            <p data-testid="engine-health-heartbeat">
              <span className="font-semibold text-slate-700">Last engine cycle: </span>
              {health.lastCycle ? (
                <span className="text-slate-700">
                  {ageLabel(health.lastCycle.run_at)} — {health.lastCycle.message}
                </span>
              ) : (
                <span className="text-slate-500">no log rows yet</span>
              )}
            </p>
          </div>
        </div>
      ) : null}
    </section>
  );
}
