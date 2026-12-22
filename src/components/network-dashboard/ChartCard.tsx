import type { ReactNode } from "react";

export type TableData = { head: string[]; rows: (string | number)[][] };

/**
 * Card frame for every visual. `table` is the same data as a table for screen readers. `tag` names a filter the
 * visual cannot honour, so a reader never takes a facility total for a department total.
 */
export function ChartCard({
  title,
  sub,
  tag,
  table,
  className = "",
  children,
}: {
  title: string;
  sub?: ReactNode;
  tag?: string | false;
  table?: TableData;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={`flex min-w-0 flex-col rounded-lg border border-nd-line bg-nd-card px-4 pb-3 pt-3.5 ${className}`}
    >
      <div className="mb-2.5 flex items-start gap-2">
        <div className="min-w-0">
          <h2 className="text-[13.5px] font-semibold leading-snug">{title}</h2>
          {sub && <div className="mt-px text-xs text-nd-ink-2">{sub}</div>}
        </div>
        {tag && (
          <span className="ml-auto flex-none whitespace-nowrap rounded bg-warning-soft px-1.5 py-px text-[11px] text-nd-watch">
            {tag}
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
      {table && (
        <div className="sr-only">
          <table>
            <caption>{title}, as a table</caption>
            <thead>
              <tr>
                {table.head.map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r) => (
                <tr key={String(r[0])}>
                  {r.map((c, i) =>
                    i ? (
                      <td key={i}>{c}</td>
                    ) : (
                      <th key={i} scope="row">
                        {c}
                      </th>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
