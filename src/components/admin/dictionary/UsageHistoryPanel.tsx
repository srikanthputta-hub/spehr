import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState } from "@/components/common/EmptyState";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import {
  buildUsageEvents,
  whereUsed,
  type UsageAlertRow,
  type UsageDependencyRow,
  type UsageKind,
  type UsageSetRow,
} from "@/lib/value-set-usage-history";
import { formatCellTime, formatDateTime } from "@/lib/format";

const KIND_LABEL: Record<UsageKind, string> = {
  used: "Used",
  bound: "Bound",
  lifecycle: "Library",
};

/** How many safety alerts are searched for the value sets they name. */
const ALERT_LIMIT = 500;
const headCls = "border-b border-line bg-surface-3 px-3 py-1 text-sm font-semibold text-ink";

const PLACE_COLUMNS: DataTableColumn<ReturnType<typeof whereUsed>[number]>[] = [
  {
    id: "set",
    header: "Value set",
    value: (r) => r.setName,
    className: "font-semibold text-ink",
    hideable: false,
  },
  {
    id: "read",
    header: "Read by, and for what",
    value: (r) => r.consumers.map((c) => `${c.where}: ${c.how}`).join("; "),
    cell: (r) =>
      r.consumers.length === 0 ? (
        <span className="text-ink-3">Not read by anything yet</span>
      ) : (
        <ul>
          {r.consumers.map((c) => (
            <li key={`${c.where}|${c.how}`} className="break-words">
              {c.where} <span className="text-ink-3">{c.how}</span>
            </li>
          ))}
        </ul>
      ),
  },
  { id: "times", header: "Times used", value: (r) => r.runtimeUses, align: "right" },
  {
    id: "last",
    header: "Last used",
    value: (r) => r.lastUsed,
    text: (r) => (r.lastUsed ? formatDateTime(r.lastUsed) : "Never"),
    cell: (r) => (r.lastUsed ? formatCellTime(r.lastUsed) : "Never"),
    className: "whitespace-nowrap",
  },
];

const LOG_COLUMNS: DataTableColumn<ReturnType<typeof buildUsageEvents>[number]>[] = [
  {
    id: "time",
    header: "Time",
    value: (e) => e.at,
    text: (e) => formatDateTime(e.at),
    cell: (e) => formatCellTime(e.at),
    className: "whitespace-nowrap",
    hideable: false,
  },
  { id: "kind", header: "Kind", value: (e) => KIND_LABEL[e.kind], className: "whitespace-nowrap" },
  {
    id: "set",
    header: "Value set",
    value: (e) => e.setName,
    className: "font-semibold text-ink",
  },
  { id: "where", header: "Where", value: (e) => e.where },
  { id: "how", header: "How", value: (e) => e.how },
  { id: "mrn", header: "MRN", value: (e) => e.mrn, className: "whitespace-nowrap" },
];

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
          .limit(ALERT_LIMIT),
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
  const shown = events.filter((e) => kinds.has(e.kind));
  const retry = () => {
    setError(null);
    setNonce((n) => n + 1);
  };

  const toggle = (k: UsageKind) =>
    setKinds((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  const problem = error && `Could not load usage history: ${error}`;
  return (
    <div data-testid="usage-history">
      <section aria-labelledby="where-used-heading">
        <h3 id="where-used-heading" className={headCls}>
          Where each value set is used{" "}
          {data && <span className="font-normal text-ink-2">({places.length} published)</span>}
        </h3>
        <DataTable
          id="value-set-places"
          label="Where each value set is used"
          columns={PLACE_COLUMNS}
          rows={places}
          rowKey={(r) => r.setName}
          loading={!data}
          error={problem}
          onRetry={retry}
          filter="Find value set or place"
          csvName="value-set-places"
          scrollClassName="max-h-[45vh]"
          empty={<EmptyState className="border-0" description="No value set is published." />}
        />
      </section>
      <section aria-labelledby="usage-log-heading">
        <h3 id="usage-log-heading" className={headCls}>
          Usage log
        </h3>
        <DataTable
          id="value-set-log"
          label="Usage log"
          columns={LOG_COLUMNS}
          rows={shown}
          rowKey={(e) => e.id}
          loading={!data}
          error={problem}
          onRetry={retry}
          filter="Find value set, place or patient"
          csvName="value-set-usage-log"
          pageSize={100}
          scrollClassName="max-h-none"
          toolbar={(Object.keys(KIND_LABEL) as UsageKind[]).map((k) => (
            <label key={k} className="flex items-center gap-1 text-xs text-ink-2">
              <input
                type="checkbox"
                className="accent-teal"
                checked={kinds.has(k)}
                onChange={() => toggle(k)}
              />
              {KIND_LABEL[k]}
            </label>
          ))}
          empty={<EmptyState className="border-0" description="No use has been recorded." />}
        />
        {data?.alerts.length === ALERT_LIMIT && (
          <p className="px-3 py-1 text-xs text-ink-3">
            Uses by safety alerts are read from the newest {ALERT_LIMIT} alerts only.
          </p>
        )}
      </section>
    </div>
  );
}
