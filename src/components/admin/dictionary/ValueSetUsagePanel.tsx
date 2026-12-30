import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState } from "@/components/common/EmptyState";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import {
  groupConsumers,
  usageRows,
  usageSummary,
  type UsageDependency,
  type UsageRow,
  type UsageSet,
} from "@/lib/value-set-usage";

const usedBy = (r: UsageRow) =>
  groupConsumers(r.consumers)
    .map((c) => (c.count > 1 ? `${c.name} (${c.count} uses)` : c.name))
    .join(", ");

const COLUMNS: DataTableColumn<UsageRow>[] = [
  {
    id: "name",
    header: "Value set",
    value: (r) => r.name,
    className: "font-semibold text-ink",
    hideable: false,
  },
  { id: "codes", header: "Codes", value: (r) => r.codeCount, align: "right" },
  {
    id: "used",
    header: "Used by",
    value: (r) => (r.inUse ? usedBy(r) : "Idle: nothing reads it yet"),
    cell: (r) =>
      r.inUse ? (
        <span title={r.consumers.join("\n")}>{usedBy(r)}</span>
      ) : (
        <span className="text-ink-3">Idle: nothing reads it yet</span>
      ),
  },
];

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

  const sum = rows && usageSummary(rows);
  return (
    <section data-testid="value-set-usage" aria-labelledby="usage-heading">
      <h2
        id="usage-heading"
        className="border-b border-line bg-surface-3 px-3 py-1 text-sm font-semibold text-ink"
      >
        Value set usage{" "}
        {sum && (
          <span className="font-normal text-ink-2">
            ({sum.inUse} in use, {sum.idle} idle of {sum.total})
          </span>
        )}
      </h2>
      <DataTable
        id="value-set-usage"
        label="Published value sets and what uses them"
        columns={COLUMNS}
        rows={rows ?? []}
        rowKey={(r) => r.id}
        loading={rows === null}
        error={failed ? "Could not load value set usage." : null}
        onRetry={() => setNonce((n) => n + 1)}
        filter="Find value set or place"
        csvName="value-set-usage"
        empty={<EmptyState className="border-0" description="No value set is published." />}
      />
    </section>
  );
}
