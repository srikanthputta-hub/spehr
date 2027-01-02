import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { InlineError } from "@/components/common/InlineError";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import { readFailed } from "@/lib/read-error";
import {
  groupConsumers,
  usageRows,
  usageSummary,
  type UsageDependency,
  type UsageRow,
  type UsageSet,
} from "@/lib/value-set-usage";

/** Which published value sets something in the app actually reads, and which are idle. */
export function ValueSetUsagePanel() {
  const [rows, setRows] = useState<UsageRow[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [sets, deps] = await Promise.all([
        supabase.from("custom_value_sets").select("id, name, oid, codes").eq("status", "published"),
        supabase.from("value_set_dependencies").select("value_set_id, consumer"),
      ]);
      if (cancelled) return;
      const failure = sets.error ?? deps.error;
      if (failure) throw new Error(failure.message);
      setFailed(null);
      const usageSets: UsageSet[] = (
        (sets.data ?? []) as Array<{
          id: string;
          name: string;
          oid: string | null;
          codes: unknown;
        }>
      ).map((s) => ({
        id: s.id,
        name: s.name,
        oid: s.oid,
        codeCount: Array.isArray(s.codes) ? s.codes.length : 0,
      }));
      setRows(usageRows(usageSets, (deps.data ?? []) as UsageDependency[]));
    })().catch((e: unknown) => {
      if (!cancelled) setFailed(e instanceof Error ? e.message : String(e));
    });
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  if (failed)
    return (
      <InlineError
        message={readFailed("The value set usage", failed)}
        onRetry={() => setNonce((n) => n + 1)}
      />
    );
  if (rows === null) return <CardSkeleton lines={4} />;
  const sum = usageSummary(rows);
  return (
    <section className="space-y-2" data-testid="value-set-usage" aria-labelledby="usage-heading">
      <h2 id="usage-heading" className="text-base font-semibold text-navy-ink">
        Value set usage{" "}
        <span className="text-sm font-normal text-slate-500">
          ({sum.inUse} in use, {sum.idle} idle of {sum.total})
        </span>
      </h2>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[560px] text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] uppercase tracking-wider text-slate-500">
              <th className="py-2 pl-4 pr-3 font-semibold md:pl-5">Value set</th>
              <th className="px-3 py-2 text-right font-semibold">Codes</th>
              <th className="py-2 pl-6 pr-4 font-semibold md:pr-5">Used by</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={3}
                  className="px-4 py-6 text-center text-[max(0.8125rem,11px)] text-slate-500"
                >
                  No value set is published yet.
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr
                key={r.id}
                className="border-t border-slate-100 first:border-t-0 hover:bg-slate-50"
              >
                <td className="py-2 pl-4 pr-3 font-medium text-slate-800 md:pl-5">{r.name}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-700">{r.codeCount}</td>
                <td className="py-2 pl-6 pr-4 md:pr-5">
                  {r.inUse ? (
                    <span className="text-slate-700" title={r.consumers.join("\n")}>
                      {groupConsumers(r.consumers)
                        .map((c) => (c.count > 1 ? `${c.name} (${c.count} uses)` : c.name))
                        .join(", ")}
                    </span>
                  ) : (
                    <span className="whitespace-nowrap rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                      Idle — nothing reads it yet
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
