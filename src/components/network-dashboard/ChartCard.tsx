import { useContext, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { CardTools, DataTable } from "./CardTools";
import type { TableData } from "./export";
import { cardId, ViewContext } from "./view-context";

type Frame = {
  title: string;
  sub?: ReactNode;
  /** Names a filter the card cannot honour, so a reader never takes a facility total for a department total. */
  tag?: string | false;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
};

/** The chrome every card of both views shares. */
export function CardFrame({
  title,
  heading = title,
  sub,
  tag,
  tools,
  className = "",
  style,
  children,
}: Frame & { heading?: ReactNode; tools?: ReactNode }) {
  return (
    <section
      id={cardId(title)}
      tabIndex={-1}
      aria-label={title}
      className={`flex min-w-0 scroll-mt-20 flex-col rounded-lg border border-nd-line bg-nd-card px-4 pb-3 pt-3.5 outline-none ${className}`}
      style={style}
    >
      <div className="mb-2.5 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[max(0.84375rem,11px)] font-semibold leading-snug">{heading}</h2>
          {sub && <div className="mt-px text-xs text-nd-ink-2">{sub}</div>}
        </div>
        {tag && (
          <span className="flex-none whitespace-nowrap rounded bg-warning-soft px-1.5 py-px text-[11px] text-nd-watch">
            {tag}
          </span>
        )}
        {tools}
      </div>
      {children}
    </section>
  );
}

/**
 * Card for a chart or a list. `table` is exactly what it shows: "View as table" shows it, "Download CSV" exports it,
 * and screen readers always get it. Leave it out while there is nothing to show. In the Visuals view the title opens
 * the matching table of the Information view: the one with the same title, or the one named by `link`.
 */
export function ChartCard({
  title,
  link = title,
  table,
  children,
  ...frame
}: Frame & { table?: TableData; link?: string }) {
  const [asTable, setAsTable] = useState(false);
  const { openTable } = useContext(ViewContext);
  const data = table?.rows.length ? table : undefined;
  return (
    <CardFrame
      {...frame}
      title={title}
      heading={
        openTable ? (
          <button
            type="button"
            data-opens={cardId(link)}
            title="Open the table in Information"
            onClick={() => openTable(link)}
            className="rounded text-left hover:text-nd-accent hover:underline"
          >
            {title}
            <ArrowUpRight
              className="ml-1 inline h-3.5 w-3.5 align-[-2px] text-nd-ink-2"
              aria-hidden
            />
            <span className="sr-only">, open the table in Information</span>
          </button>
        ) : (
          title
        )
      }
      tools={
        data && (
          <CardTools
            title={title}
            table={data}
            shown={asTable}
            onToggle={() => setAsTable(!asTable)}
          />
        )
      }
    >
      {data && asTable ? (
        <DataTable title={title} table={data} />
      ) : (
        <>
          <div className="min-w-0 flex-1">{children}</div>
          {data && <DataTable title={title} table={data} hidden />}
        </>
      )}
    </CardFrame>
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
