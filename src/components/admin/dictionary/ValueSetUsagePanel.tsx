import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { InlineError } from "@/components/common/InlineError";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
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
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [sets, deps] = await Promise.all([
        supabase.from("custom_value_sets").select("id, name, oid, codes").eq("status", "published"),
        supabase.from("value_set_dependencies").select("value_set_id, consumer"),
      ]);
      if (cancelled) return;
      if (sets.error || deps.error) throw new Error("read failed");
      setFailed(false);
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
    })().catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  if (failed)
    return (
      <InlineError
        message="Could not load value set usage."
        onRetry={() => setNonce((n) => n + 1)}
      />
    );
  if (rows === null) return <CardSkeleton lines={4} />;
  const sum = usageSummary(rows);
  return (
    <section className="space-y-2" data-testid="value-set-usage" aria-labelledby="usage-heading">
      <h2 id="usage-heading" className="text-lg font-semibold text-[#0c2340]">
        Value set usage{" "}
        <span className="text-sm font-normal text-slate-500">
          ({sum.inUse} in use, {sum.idle} idle of {sum.total})
        </span>
      </h2>
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="text-left text-slate-500">
              <th className="px-3 py-2 font-semibold">Value set</th>
              <th className="px-3 py-2 font-semibold">Codes</th>
              <th className="px-3 py-2 font-semibold">Used by</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="px-3 py-1.5 font-medium text-slate-800">{r.name}</td>
                <td className="px-3 py-1.5 font-mono text-slate-600">{r.codeCount}</td>
                <td className="px-3 py-1.5">
                  {r.inUse ? (
                    <span className="text-slate-700" title={r.consumers.join("\n")}>
                      {groupConsumers(r.consumers)
                        .map((c) => (c.count > 1 ? `${c.name} (${c.count} uses)` : c.name))
                        .join(", ")}
                    </span>
                  ) : (
                    <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800">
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
