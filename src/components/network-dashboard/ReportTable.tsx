import { useContext, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown, Search } from "lucide-react";
import { CardFrame, EmptyChart, Swatch } from "./ChartCard";
import { DownloadButton } from "./CardTools";
import { cellText, ExportContext, type Cell, type TableData } from "./export";
import { arrange, isText, sortValue, type Sort } from "./table-sort";

export type ReportRow = {
  color?: string;
  selected?: boolean;
  /** Makes the first cell a button that filters. */
  onSelect?: () => void;
};

/** Lists longer than this get a filter box. */
const FILTER_FROM = 12;

/**
 * Table card of the Information view: sorts by any column, filters long lists, and exports exactly the rows on show in
 * the order on show. `row` and `cell` get the index in `table.rows`, whatever the current order.
 */
export function ReportTable({
  title,
  sub,
  tag,
  table,
  row,
  cell,
  bars = [],
  ranks,
  sequence = false,
  sortable = true,
  className = "",
  empty,
}: {
  title: string;
  sub?: ReactNode;
  tag?: string | false;
  /** undefined while loading */
  table?: TableData;
  row?: (index: number) => ReportRow;
  /** Own content for a cell; undefined falls back to its text. */
  cell?: (index: number, column: number) => ReactNode;
  /** columns with a bar behind the number */
  bars?: number[];
  /** Words with an order of their own, e.g. Act now, Watch, Steady. */
  ranks?: string[];
  /** The first column is a time axis: sorting by it keeps or reverses the given order. */
  sequence?: boolean;
  sortable?: boolean;
  className?: string;
  empty?: ReactNode;
}) {
  const scope = useContext(ExportContext);
  const [sort, setSort] = useState<Sort | null>(null);
  const [query, setQuery] = useState("");
  const all = table?.rows ?? [];
  if (!table || !all.length)
    return (
      <CardFrame title={title} sub={sub} tag={tag} className={className}>
        <EmptyChart>{empty}</EmptyChart>
      </CardFrame>
    );

  const long = all.length >= FILTER_FROM;
  const order = arrange(table, { sort, query: long ? query : "", ranks, sequence });
  const text = table.head.map((_, c) => isText(all.map((r) => r[c])));
  const peak = new Map(
    bars.map((c) => [c, Math.max(1, ...all.map((r) => Number(sortValue(r[c])) || 0))]),
  );
  const shown = (c: Cell) => (typeof c === "number" ? c.toLocaleString("en-US") : cellText(c));
  const line = "border-b border-nd-line px-2.5 py-[5px] group-last:border-0";

  return (
    <CardFrame
      title={title}
      sub={sub}
      tag={tag}
      className={className}
      tools={
        <DownloadButton
          title={title}
          scope={scope}
          table={{ head: table.head, rows: order.map((i) => all[i]) }}
        />
      }
    >
      {long && (
        <div className="mb-2 flex items-center gap-2.5">
          <label className="relative min-w-0 max-w-[240px] flex-1">
            <span className="sr-only">Filter rows: {title}</span>
            <Search
              className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-nd-ink-2"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter rows"
              className="h-7 w-full rounded-md border border-nd-line-2 bg-nd-card pl-7 pr-2 text-xs placeholder:text-nd-ink-2"
            />
          </label>
          <span role="status" className="text-xs tabular-nums text-nd-ink-2">
            {query.trim() ? `${order.length} of ${all.length} rows` : `${all.length} rows`}
          </span>
        </div>
      )}
      <div
        className="relative max-h-[366px] overflow-auto"
        tabIndex={0}
        role="region"
        aria-label={`${title}, table`}
      >
        <table className="w-full border-separate border-spacing-0 text-[max(0.78125rem,11px)] tabular-nums">
          <caption className="sr-only">{title}, as a table</caption>
          <thead>
            <tr>
              {table.head.map((h, c) => {
                const on = sort?.col === c ? sort : null;
                const Icon = on ? (on.desc ? ArrowDown : ArrowUp) : ChevronsUpDown;
                return (
                  <th
                    key={h}
                    scope="col"
                    aria-sort={on ? (on.desc ? "descending" : "ascending") : undefined}
                    className={`sticky top-0 border-b border-nd-line-2 bg-nd-card px-2.5 py-1.5 align-bottom text-xs font-medium text-nd-ink-2 ${
                      c ? "z-10" : "left-0 z-20 !pl-0"
                    } ${c && !text[c] ? "text-right" : "text-left"}`}
                  >
                    {sortable ? (
                      <button
                        type="button"
                        onClick={() =>
                          // numbers start with the largest, words with A
                          setSort({ col: c, desc: on ? !on.desc : c > 0 && !text[c] })
                        }
                        className={`rounded hover:text-nd-ink ${
                          c && !text[c] ? "text-right" : "text-left"
                        } ${on ? "font-semibold text-nd-ink" : ""}`}
                      >
                        {h.slice(0, h.lastIndexOf(" ") + 1)}
                        {/* the arrow never wraps to a line of its own */}
                        <span className="whitespace-nowrap">
                          {h.slice(h.lastIndexOf(" ") + 1)}
                          <Icon
                            className={`ml-1 inline h-3 w-3 align-[-2px] ${on ? "" : "opacity-45"}`}
                            aria-hidden
                          />
                        </span>
                      </button>
                    ) : (
                      h
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {order.map((i) => {
              const r = all[i];
              const { color, selected, onSelect } = row?.(i) ?? {};
              const back = selected ? "bg-nd-mark-soft" : "bg-nd-card group-hover:bg-nd-hover";
              const name = cell?.(i, 0) ?? shown(r[0]);
              return (
                <tr key={i} className="group">
                  <th
                    scope="row"
                    className={`${line} ${back} sticky left-0 z-[5] min-w-[104px] max-w-[300px] !pl-0 text-left font-medium ${
                      cellText(r[0]).length > 36 ? "" : "min-[640px]:whitespace-nowrap"
                    }`}
                  >
                    {onSelect ? (
                      <button
                        type="button"
                        aria-pressed={!!selected}
                        aria-label={`${cellText(r[0])}. Filter the page`}
                        onClick={onSelect}
                        className="inline-flex items-center gap-2 rounded text-left hover:underline"
                      >
                        {color && <Swatch color={color} />}
                        {name}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        {color && <Swatch color={color} />}
                        {name}
                      </span>
                    )}
                  </th>
                  {r.slice(1).map((v, n) => {
                    const c = n + 1;
                    const top = peak.get(c);
                    const own = cell?.(i, c);
                    const share = typeof v === "string" && /%$| of /.test(v) ? 100 : top;
                    return (
                      <td
                        key={c}
                        className={`${line} ${back} ${
                          text[c] ? "min-w-[90px] text-left" : "text-right"
                        } ${!text[c] || cellText(v).length < 25 ? "whitespace-nowrap" : ""}`}
                      >
                        {own ??
                          (top ? (
                            <Bar share={(Number(sortValue(v)) || 0) / share!}>{shown(v)}</Bar>
                          ) : (
                            shown(v)
                          ))}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!order.length && (
          <p className="py-6 text-center text-nd-ink-2">No row contains this text.</p>
        )}
      </div>
    </CardFrame>
  );
}

/** A number with a bar behind its size, right aligned. */
function Bar({ share, children }: { share: number; children: string }) {
  return (
    <div className="flex items-center justify-end gap-2">
      <span
        className="hidden h-1.5 w-14 flex-none overflow-hidden rounded bg-nd-mark-soft min-[640px]:block"
        aria-hidden
      >
        <i
          className="block h-full rounded bg-nd-mark"
          style={{ width: `${100 * Math.min(1, share)}%` }}
        />
      </span>
      <span className="min-w-[44px]">{children}</span>
    </div>
  );
}

/** Table cards side by side. In two columns, one left over takes the full width. */
export function TableGrid({ columns = 2, children }: { columns?: 2 | 3; children: ReactNode }) {
  return (
    <div
      className={`col-span-12 grid grid-cols-1 gap-3 ${
        columns === 3
          ? "min-[1100px]:grid-cols-3"
          : "min-[1100px]:grid-cols-2 min-[1100px]:[&>:last-child:nth-child(odd)]:col-span-2"
      }`}
    >
      {children}
    </div>
  );
}
