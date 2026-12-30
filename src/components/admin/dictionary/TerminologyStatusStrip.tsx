import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatElapsed } from "@/lib/format";

/** One line on the state of the terminology services: is UMLS reachable, what the library holds, how codes resolve. */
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
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-0.5 border-b border-line bg-surface-2 px-3 py-1 text-xs text-ink-2 [&_dt]:text-ink-3 [&>div]:flex [&>div]:items-center [&>div]:gap-1.5">
      <div>
        <dt>UMLS</dt>
        <dd className={umlsOk === false ? "font-semibold text-critical" : undefined}>
          {umlsOk === null
            ? "Checking…"
            : umlsOk
              ? `Connected${umlsMs === null ? "" : `, ${umlsMs} ms`}`
              : "Not reachable"}
        </dd>
        {umlsOk === false && (
          <Button
            size="sm"
            variant="outline"
            className="h-6"
            onClick={() => {
              setUmlsOk(null);
              void pingUmls().catch(() => setUmlsOk(false));
            }}
          >
            Retry
          </Button>
        )}
      </div>
      <div>
        <dt>Library value sets</dt>
        <dd>
          {vsCounts ? (
            `${vsCounts.published} published, ${vsCounts.review} in review, ${vsCounts.draft} draft, ${vsCounts.retired} retired`
          ) : countsFailed ? (
            <Button
              size="sm"
              variant="outline"
              className="h-6"
              onClick={() => void loadCounts().catch(() => setCountsFailed(true))}
            >
              Could not load. Retry
            </Button>
          ) : (
            <Skeleton className="h-3 w-44" aria-label="Loading value set counts" />
          )}
        </dd>
      </div>
      <div className="max-md:!hidden">
        <dt>Answered from cache</dt>
        <dd>
          {cacheHit === null ? "Not recorded" : `${cacheHit}% of the last ${cacheSampleSize}`}
        </dd>
      </div>
      <div className="max-md:!hidden">
        <dt>Last code resolved</dt>
        <dd>{lastResolvedAt ? `${formatElapsed(lastResolvedAt)} ago` : "Not recorded"}</dd>
      </div>
    </dl>
  );
}
