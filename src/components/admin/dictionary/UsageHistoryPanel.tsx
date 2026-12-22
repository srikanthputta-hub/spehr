import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { InlineError } from "@/components/common/InlineError";
import {
  buildUsageEvents,
  whereUsed,
  type UsageAlertRow,
  type UsageDependencyRow,
  type UsageKind,
  type UsageSetRow,
} from "@/lib/value-set-usage-history";
import { formatDateTime } from "@/lib/format";

const KIND_LABEL: Record<UsageKind, string> = {
  used: "Used",
  bound: "Bound",
  lifecycle: "Library",
};
const KIND_TONE: Record<UsageKind, string> = {
  used: "border-emerald-300 bg-emerald-50 text-emerald-800",
  bound: "border-sky-300 bg-sky-50 text-sky-800",
  lifecycle: "border-slate-300 bg-slate-50 text-slate-700",
};

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatDateTime(d);
}

/**
 * Usage History: a log of where and how the value sets are used in SPEHR, and a table of every place each set is read.
 * Read-only.
 */
export function UsageHistoryPanel() {
  const [data, setData] = useState<{
    sets: UsageSetRow[];
    deps: UsageDependencyRow[];
    alerts: UsageAlertRow[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [query, setQuery] = useState("");
  const [kinds, setKinds] = useState<Set<UsageKind>>(new Set(["used", "bound", "lifecycle"]));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // tables outside the generated types are read through an untyped handle
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = supabase as any;
      const [sets, deps, alerts] = await Promise.all([
        db
          .from("custom_value_sets")
          .select("id, name, oid, status, published_at, change_history")
          .in("status", ["published", "draft", "review", "deprecated"]),
        db
          .from("value_set_dependencies")
          .select(
            "id, consumer, consumer_file, purpose, lookup_mode, value_set_name, value_set_id, updated_at, created_at",
          ),
        db
          .from("clinical_safety_alerts")
          .select("id, created_at, mrn, kind, rule_id, family")
          .ilike("family", "%Value Sets:%")
          .order("created_at", { ascending: false })
          .limit(500),
      ]);
      if (cancelled) return;
      const failure = sets.error ?? deps.error ?? alerts.error;
      if (failure) {
        setError(String(failure.message ?? failure));
        return;
      }
      // no foreign key links the two tables, so join by id here
      const setRows = (sets.data ?? []) as UsageSetRow[];
      const byId = new Map(setRows.map((r) => [r.id, r]));
      const depRows = (
        (deps.data ?? []) as (UsageDependencyRow & { value_set_id?: string | null })[]
      ).map((d) => {
        const hit = d.value_set_id ? byId.get(d.value_set_id) : undefined;
        return { ...d, custom_value_sets: hit ? { id: hit.id, name: hit.name } : null };
      });
      setData({
        sets: setRows,
        deps: depRows,
        alerts: (alerts.data ?? []) as UsageAlertRow[],
      });
    })().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  const events = useMemo(() => (data ? buildUsageEvents(data) : []), [data]);
  const places = useMemo(
    () => (data ? whereUsed({ sets: data.sets, events, deps: data.deps }) : []),
    [data, events],
  );
  const q = query.trim().toLowerCase();
  const shown = events.filter(
    (e) =>
      kinds.has(e.kind) &&
      (!q || `${e.setName} ${e.where} ${e.how} ${e.mrn ?? ""}`.toLowerCase().includes(q)),
  );

  if (error)
    return (
      <div data-testid="usage-history-error">
        <InlineError
          message={`Could not load usage history: ${error}`}
          onRetry={() => {
            setError(null);
            setNonce((n) => n + 1);
          }}
        />
      </div>
    );
  if (!data) return <p className="text-sm text-slate-500">Loading usage history…</p>;

  const toggle = (k: UsageKind) =>
    setKinds((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  return (
    <div className="space-y-6" data-testid="usage-history">
      <section className="space-y-2" aria-labelledby="where-used-heading">
        <h3 id="where-used-heading" className="text-base font-semibold text-[#0c2340]">
          Where each value set is used{" "}
          <span className="text-sm font-normal text-slate-500">({places.length} published)</span>
        </h3>
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="text-left text-slate-500">
                <th className="px-3 py-2 font-semibold">Value set</th>
                <th className="px-3 py-2 font-semibold">Read by (where, and for what)</th>
                <th className="px-3 py-2 font-semibold">Times used</th>
                <th className="px-3 py-2 font-semibold">Last used</th>
              </tr>
            </thead>
            <tbody>
              {places.map((r) => (
                <tr key={r.setName} className="border-t border-slate-100 align-top">
                  <td className="px-3 py-1.5 font-medium text-slate-800">{r.setName}</td>
                  <td className="px-3 py-1.5">
                    {r.consumers.length === 0 ? (
                      <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800">
                        Not read by anything yet
                      </span>
                    ) : (
                      <ul className="space-y-0.5">
                        {r.consumers.map((c) => (
                          <li key={`${c.where}|${c.how}`} className="break-words text-slate-700">
                            {c.where} <span className="text-slate-500">— {c.how}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td className="px-3 py-1.5 font-mono text-slate-700">{r.runtimeUses}</td>
                  <td className="px-3 py-1.5 text-slate-600">
                    {r.lastUsed ? when(r.lastUsed) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2" aria-labelledby="usage-log-heading">
        <h3 id="usage-log-heading" className="text-base font-semibold text-[#0c2340]">
          Usage log{" "}
          <span className="text-sm font-normal text-slate-500">
            ({shown.length} of {events.length})
          </span>
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="w-full max-w-xs rounded-md border border-slate-300 px-2 py-1 text-sm"
            placeholder="Filter by value set, place or patient"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Filter the usage log"
            data-testid="usage-filter"
          />
          {(Object.keys(KIND_LABEL) as UsageKind[]).map((k) => (
            <label key={k} className="flex items-center gap-1 text-xs text-slate-700">
              <input type="checkbox" checked={kinds.has(k)} onChange={() => toggle(k)} />
              {KIND_LABEL[k]}
            </label>
          ))}
        </div>
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {shown.length === 0 && (
            <li className="px-3 py-3 text-sm italic text-slate-500">Nothing matches.</li>
          )}
          {shown.slice(0, 300).map((e) => (
            <li
              key={e.id}
              className="flex flex-wrap items-start gap-x-3 gap-y-0.5 px-3 py-2 text-[12px]"
              data-testid="usage-event"
              data-kind={e.kind}
            >
              <span className="w-36 shrink-0 font-mono text-[11px] text-slate-500">
                {when(e.at)}
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${KIND_TONE[e.kind]}`}
              >
                {KIND_LABEL[e.kind]}
              </span>
              <span className="min-w-[12rem] flex-1 break-words">
                <strong className="text-slate-900">{e.setName}</strong>
                <span className="text-slate-600"> · {e.where}</span>
                <span className="block text-slate-700">{e.how}</span>
                {e.mrn && <span className="font-mono text-[11px] text-slate-500">{e.mrn}</span>}
              </span>
            </li>
          ))}
        </ul>
        {shown.length > 300 && (
          <p className="text-xs text-slate-500">Showing the newest 300 entries.</p>
        )}
      </section>
    </div>
  );
}
