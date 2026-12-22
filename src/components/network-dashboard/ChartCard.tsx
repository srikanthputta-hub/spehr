import { useState, type CSSProperties, type ReactNode } from "react";
import { CardTools, DataTable } from "./CardTools";
import type { TableData } from "./export";

/**
 * Card frame for every visual. `table` is exactly what the visual plots: "View as table" shows it, "Download CSV"
 * exports it, and screen readers always get it. Leave it out while there is nothing to plot. `tag` names a filter the
 * visual cannot honour, so a reader never takes a facility total for a department total.
 */
export function ChartCard({
  title,
  sub,
  tag,
  table,
  className = "",
  style,
  children,
}: {
  title: string;
  sub?: ReactNode;
  tag?: string | false;
  table?: TableData;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  const data = table?.rows.length ? table : undefined;
  return (
    <section
      aria-label={title}
      className={`flex min-w-0 flex-col rounded-lg border border-nd-line bg-nd-card px-4 pb-3 pt-3.5 ${className}`}
      style={style}
    >
      <div className="mb-2.5 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13.5px] font-semibold leading-snug">{title}</h2>
          {sub && <div className="mt-px text-xs text-nd-ink-2">{sub}</div>}
        </div>
        {tag && (
          <span className="flex-none whitespace-nowrap rounded bg-warning-soft px-1.5 py-px text-[11px] text-nd-watch">
            {tag}
          </span>
        )}
        {data && (
          <CardTools
            title={title}
            table={data}
            shown={asTable}
            onToggle={() => setAsTable(!asTable)}
          />
        )}
      </div>
      {data && asTable ? (
        <DataTable title={title} table={data} />
      ) : (
        <>
          <div className="min-w-0 flex-1">{children}</div>
          {data && <DataTable title={title} table={data} hidden />}
        </>
      )}
    </section>
  );
}

export function EmptyChart({ children }: { children?: ReactNode }) {
  return (
    <p className="py-9 text-center text-nd-ink-2">
      {children ?? "Nothing matches these filters. Widen the time window or clear a filter."}
    </p>
  );
}

export function Swatch({ color, outline }: { color: string; outline?: string }) {
  return (
    <i
      aria-hidden
      className="inline-block h-[9px] w-[9px] flex-none rounded-[2.5px]"
      style={{ background: color, ...(outline ? { border: `1.5px solid ${outline}` } : {}) }}
    />
  );
}

export function Legend({ items }: { items: { label: string; color: string; outline?: string }[] }) {
  return (
    <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-nd-ink-2">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <Swatch color={i.color} outline={i.outline} />
          {i.label}
        </span>
      ))}
    </div>
  );
}
