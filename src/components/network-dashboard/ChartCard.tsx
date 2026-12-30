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

/** The panel every chart and table of both views sits in: its name on a bar, and its content. */
export function CardFrame({
  title,
  heading = title,
  sub,
  tag,
  tools,
  flush = false,
  className = "",
  style,
  children,
}: Frame & {
  heading?: ReactNode;
  tools?: ReactNode;
  /** a table runs to the edges */ flush?: boolean;
}) {
  return (
    <section
      id={cardId(title)}
      tabIndex={-1}
      aria-label={title}
      className={`flex min-w-0 scroll-mt-32 flex-col border border-nd-line bg-nd-card outline-none ${className}`}
      style={style}
    >
      <div className="flex min-h-7 items-center gap-2 border-b border-nd-line bg-surface-3 px-2 py-0.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <h2 className="text-sm font-semibold">{heading}</h2>
          {sub && <div className="text-xs text-nd-ink-2">{sub}</div>}
        </div>
        {tag && <Tag>{tag}</Tag>}
        {tools}
      </div>
      <div className={`flex min-w-0 flex-1 flex-col ${flush ? "" : "p-3"}`}>{children}</div>
    </section>
  );
}

/** Says that a filter does not reach a figure. */
export function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="flex-none whitespace-nowrap border border-nd-line-2 bg-nd-card px-1 text-2xs text-nd-ink-2">
      {children}
    </span>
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
      flush={!!data && asTable}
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
