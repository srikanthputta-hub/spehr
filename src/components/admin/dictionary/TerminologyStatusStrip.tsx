import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Skeleton } from "@/components/ui/skeleton";
import { Activity, Database, Gauge, Clock } from "lucide-react";

// Renders "just now" / "3m ago" / "2h ago" from a real timestamp. Never
// invents a value — the caller passes `null` when there is no real
// `terminology_audit` row yet, and we render "—" for that case.
function formatRelative(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 0) return "just now";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  return `${day}d ago`;
}

export function TerminologyStatusStrip() {
  const [umlsMs, setUmlsMs] = useState<number | null>(null);
  const alive = useRef(true);
  /** null until the first answer: "Live" and "0 published" are claims, not placeholders. */
  const [umlsOk, setUmlsOk] = useState<boolean | null>(null);
  const [vsCounts, setVsCounts] = useState<{
    published: number;
    review: number;
    draft: number;
    retired: number;
  } | null>(null);
  const [countsFailed, setCountsFailed] = useState(false);
  // Real cache-hit-rate + last-resolved timestamp, both derived from
  // `terminology_audit` (written by `terminology-resolver.ts` on every
  // resolution attempt, with a genuine `cache_hit` boolean per row) — not a
  // synthetic random walk. `null` means "no audit rows yet", rendered as "—".
  const [cacheHit, setCacheHit] = useState<number | null>(null);
  const [cacheSampleSize, setCacheSampleSize] = useState(0);
  const [lastResolvedAt, setLastResolvedAt] = useState<string | null>(null);
  const [, forceTick] = useState(0);

  const loadCounts = useCallback(async () => {
    const [{ data: vs, error }, { data: auditRows }] = await Promise.all([
      supabase.from("custom_value_sets").select("status"),
      // Real cache-hit rate + last-resolved time, sampled from the most
      // recent resolver audit rows — every one written with a genuine
      // cache_hit flag by terminology-resolver.ts.
      supabase
        .from("terminology_audit")
        .select("cache_hit, created_at")
        .order("created_at", { ascending: false })
        .limit(200),
    ]);
    if (!alive.current) return;
    setCountsFailed(!!error);
    if (vs) {
      const c = { published: 0, review: 0, draft: 0, retired: 0 };
      vs.forEach((r) => {
        if (r.status === "published") c.published++;
        else if (r.status === "review") c.review++;
        else if (r.status === "draft") c.draft++;
        else if (r.status === "deprecated" || r.status === "retired") c.retired++;
      });
      setVsCounts(c);
    }
    // a failed read keeps the last figures; an empty table really has none
    if (auditRows) {
      const hits = auditRows.filter((r) => r.cache_hit).length;
      setCacheHit(auditRows.length ? Math.round((hits / auditRows.length) * 100) : null);
      setCacheSampleSize(auditRows.length);
      setLastResolvedAt(auditRows[0]?.created_at ?? null);
    }
  }, []);

  const pingUmls = useCallback(async () => {
    const t0 = performance.now();
    const { error } = await supabase.functions.invoke("umls-proxy", {
      body: { action: "snomed", params: { string: "hypertension", pageSize: 1 } },
    });
    if (!alive.current) return;
    setUmlsOk(!error);
    setUmlsMs(error ? null : Math.round(performance.now() - t0));
  }, []);

  useEffect(() => {
    alive.current = true;
    // A read that fails leaves the last figures in place and is tried again on the next turn.
    const run = (job: () => Promise<void>, onFail: () => void) =>
      void job().catch(() => {
        if (alive.current) onFail();
      });
    const counts = () => run(loadCounts, () => setCountsFailed(true));
    const ping = () => run(pingUmls, () => setUmlsOk(false));
    counts();
    ping();
    // Nothing is read while the tab is in the background; the status light needs a check every five minutes, not two a
    // minute.
    const whenVisible = (job: () => void) => () => {
      if (document.visibilityState === "visible") job();
    };
    const timers = [
      setInterval(whenVisible(counts), 60_000),
      setInterval(whenVisible(ping), 300_000),
      // keeps "Last resolved: 2m ago" moving between reads
      setInterval(() => forceTick((n) => n + 1), 30_000),
    ];
    return () => {
      alive.current = false;
      timers.forEach(clearInterval);
    };
  }, [loadCounts, pingUmls]);

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-xl border border-slate-200 bg-gradient-to-r from-slate-50 to-white px-4 py-2.5 text-xs shadow-sm">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="font-semibold text-slate-900">🔬 S.P.E.H.R. Terminology Services</span>
        <span className="hidden text-slate-400 sm:inline">·</span>
        <span className="text-slate-500">VSAC-aligned · UMLS-powered · FHIR R4</span>
      </div>
      <div className="flex items-center gap-1.5">
        <Activity className="h-3 w-3 text-emerald-600" />
        <span className="text-slate-500">UMLS API</span>
        <span
          className={`font-semibold ${umlsOk === null ? "text-slate-600" : umlsOk ? "text-emerald-700" : "text-rose-700"}`}
        >
          ● {umlsOk === null ? "Checking…" : umlsOk ? "Live" : "Not reachable"}
        </span>
        {umlsOk === false && (
          <button
            type="button"
            className="rounded border border-slate-300 px-1.5 font-semibold text-slate-700 hover:bg-slate-100"
            onClick={() => {
              setUmlsOk(null);
              void pingUmls().catch(() => setUmlsOk(false));
            }}
          >
            Retry
          </button>
        )}
        {umlsMs != null && <span className="tabular-nums text-slate-600">{umlsMs} ms</span>}
      </div>
      <div className="flex flex-wrap items-center gap-x-1.5">
        <Database className="h-3 w-3 text-slate-500" />
        <span className="text-slate-500">Library value sets</span>
        {vsCounts ? (
          <>
            <span className="font-semibold text-emerald-700">{vsCounts.published} published</span>
            <span className="font-semibold text-amber-700">
              <span className="hidden text-slate-400 sm:inline">·</span> {vsCounts.review} in review
            </span>
            <span className="font-semibold text-slate-700">
              <span className="hidden text-slate-400 sm:inline">·</span> {vsCounts.draft} draft
            </span>
            <span className="font-semibold text-slate-700">
              <span className="hidden text-slate-400 sm:inline">·</span> {vsCounts.retired} retired
            </span>
          </>
        ) : countsFailed ? (
          <button
            type="button"
            className="rounded border border-slate-300 px-1.5 font-semibold text-slate-700 hover:bg-slate-100"
            onClick={() => void loadCounts().catch(() => setCountsFailed(true))}
          >
            Could not load. Retry
          </button>
        ) : (
          <Skeleton className="h-3 w-44" aria-label="Loading value set counts" />
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <Gauge className="h-3 w-3 text-slate-500" />
        <span className="text-slate-500">Cache</span>
        <span className="font-semibold text-slate-800">
          {cacheHit != null ? `${cacheHit}% hit rate (n=${cacheSampleSize})` : "not yet tracked"}
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <Clock className="h-3 w-3 text-slate-500" />
        <span className="text-slate-500">Last resolved:</span>
        <span className="font-semibold text-slate-800">{formatRelative(lastResolvedAt)}</span>
      </div>
    </div>
  );
}
