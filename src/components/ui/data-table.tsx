import { Fragment, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { InlineError } from "@/components/common/InlineError";
import { nextSort, sortRows, toCsv, type CellValue, type SortState } from "@/lib/data-table";
import { cn } from "@/lib/utils";

export interface DataTableColumn<T> {
  id: string;
  /** Column name, in the header and the CSV. */
  header: string;
  /** Shown after the name in the header, e.g. an InfoHint. */
  hint?: ReactNode;
  /** What the cell shows. Without it the cell shows `value`. */
  cell?: (row: T) => ReactNode;
  /** The plain value used to sort and export. A column without one (buttons) does neither. */
  value?: (row: T) => CellValue;
  /** Text for the CSV when it differs from the sort value, e.g. a formatted date. */
  text?: (row: T) => CellValue;
  align?: "left" | "right";
  className?: string;
}

export interface DataTableProps<T> {
  /** Names the table for tests. */
  id: string;
  /** Accessible name. */
  label: string;
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  /** Why the rows could not be read. Rows already on screen stay, under the message; without rows it stands alone. */
  error?: string | null;
  onRetry?: () => void;
  /** Shown when there are no rows at all. */
  empty: ReactNode;
  /** Controls above the table, e.g. its search box. */
  toolbar?: ReactNode;
  /** File name of the CSV export, without date or extension. Leave out for no export. */
  csvName?: string;
  /** Colour of the header row. */
  head?: "light" | "navy" | "black";
  /** Rows per page. All rows are sorted before they are split. */
  pageSize?: number;
  /** Runs on a click on the row or Enter while it has focus. */
  onRowActivate?: (row: T) => void;
  /** A red or amber stripe at the start of the row. It must repeat what the row also says in words. */
  severity?: (row: T) => "critical" | "warning" | "none";
  /** A full-width row under this one, e.g. an edit form. */
  renderDetail?: (row: T) => ReactNode;
  className?: string;
  /** Classes of the scrolling area, e.g. a height. */
  scrollClassName?: string;
}

// Drawn over the cell's edge, not as a border: a border would push the row out of line with its heading.
const STRIPE = {
  critical: "relative before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-critical",
  warning: "relative before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-warning",
  none: "",
};
// The first and last columns line up with the 16 px padding of the card heading above.
const EDGES = "first:pl-4 last:pr-4";
const FOCUS_ROW = 'tr[data-row="true"]';
const INTERACTIVE = "a, button, input, select, textarea, label, [role=menuitem]";

const HEAD = {
  light: "bg-slate-100 text-slate-600 border-b border-slate-300",
  navy: "bg-navy text-slate-100",
  black: "bg-slate-900 text-slate-100",
};

function downloadCsv(name: string, csv: string) {
  // The byte order mark makes Excel read the file as UTF-8.
  const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * The app's one data table: header, sorting by a click on a column name, pages, and the loading, empty and error states.
 *
 * Keyboard: Tab reaches the header buttons and one row; arrow keys, Home and End move between rows and Enter opens the
 * row.
 */
export function DataTable<T>({
  id,
  label,
  columns,
  rows,
  rowKey,
  loading = false,
  error,
  onRetry,
  empty,
  toolbar,
  csvName,
  head = "light",
  pageSize,
  onRowActivate,
  severity,
  renderDetail,
  className,
  scrollClassName,
}: DataTableProps<T>) {
  const [sort, setSort] = useState<SortState>(null);
  const [page, setPage] = useState(1);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  const sorted = useMemo(
    () =>
      sort
        ? sortRows(rows, columns.find((c) => c.id === sort.column)?.value, sort.direction)
        : rows,
    [rows, columns, sort],
  );
  const pages = pageSize ? Math.max(1, Math.ceil(sorted.length / pageSize)) : 1;
  const current = Math.min(page, pages);
  const visible = pageSize ? sorted.slice((current - 1) * pageSize, current * pageSize) : sorted;
  // The one row Tab stops at: the last one used, or the first.
  const tabStop = visible.some((r) => rowKey(r) === activeKey)
    ? activeKey
    : visible[0] && rowKey(visible[0]);

  const onRowKeyDown = (e: KeyboardEvent<HTMLTableRowElement>, row: T) => {
    // Keys pressed in a button or field inside the row belong to that control.
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" && onRowActivate) {
      e.preventDefault();
      onRowActivate(row);
      return;
    }
    const all = [...tableRef.current!.querySelectorAll<HTMLElement>(FOCUS_ROW)];
    const at = all.indexOf(e.currentTarget);
    const target = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (target === undefined) return;
    e.preventDefault();
    all[target]?.focus();
  };

  const exportCsv = () => {
    const cols = columns.filter((c) => c.text ?? c.value);
    downloadCsv(
      csvName!,
      toCsv(
        cols.map((c) => c.header),
        sorted.map((r) => cols.map((c) => (c.text ?? c.value)!(r))),
      ),
    );
  };

  const showSkeleton = loading && rows.length === 0 && !error;
  // Headings over nothing would look like an empty list: without rows a failed read shows only its message.
  const onlyError = !!error && rows.length === 0;
  const showEmpty = !showSkeleton && !error && visible.length === 0;

  return (
    <div className={cn("min-w-0", className)} data-testid={`table-${id}`}>
      {(toolbar || csvName) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2 print:hidden">
          {toolbar}
          {csvName && (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={exportCsv}
              disabled={sorted.length === 0}
            >
              <Download aria-hidden /> Download CSV
            </Button>
          )}
        </div>
      )}

      {error && (
        <div className="px-4 py-3">
          <InlineError message={error} onRetry={onRetry} />
        </div>
      )}

      {!onlyError && (
        <div className={cn("scroll-feed relative", scrollClassName)}>
          <table
            ref={tableRef}
            aria-label={label}
            aria-busy={loading}
            className={cn(
              "w-full text-left text-[max(0.78125rem,11px)] tabular-nums text-slate-700",
              // On a phone a table of many columns is as wide as its text needs and scrolls, instead of breaking every
              // name in two. One of few columns fits.
              visible.length > 0 && columns.length > 4 && "max-md:w-max max-md:min-w-full",
            )}
          >
            <thead className={cn("sticky top-0 z-10", HEAD[head])}>
              <tr>
                {columns.map((c) => {
                  const direction = sort?.column === c.id ? sort.direction : null;
                  return (
                    <th
                      key={c.id}
                      scope="col"
                      aria-sort={
                        !c.value
                          ? undefined
                          : direction === "asc"
                            ? "ascending"
                            : direction === "desc"
                              ? "descending"
                              : "none"
                      }
                      className={cn(
                        "px-2 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] max-md:whitespace-nowrap",
                        EDGES,
                        c.align === "right" && "text-right",
                      )}
                    >
                      <span className="inline-flex items-center gap-1 text-left">
                        {c.value ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSort(nextSort(sort, c.id));
                              setPage(1);
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 text-left font-semibold uppercase tracking-[0.06em] underline-offset-2 hover:underline"
                          >
                            {c.header}
                            {direction === "asc" && <ArrowUp aria-hidden className="h-3 w-3" />}
                            {direction === "desc" && <ArrowDown aria-hidden className="h-3 w-3" />}
                          </button>
                        ) : (
                          c.header
                        )}
                        {c.hint}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            {/* The card below the last row has its own edge. */}
            <tbody className="[&>tr:last-child>td]:border-b-0">
              {showSkeleton &&
                Array.from({ length: 6 }, (_, r) => (
                  <tr key={r} aria-hidden>
                    {columns.map((c) => (
                      <td key={c.id} className={cn("border-b border-slate-200 px-2 py-2", EDGES)}>
                        <Skeleton
                          className={cn("h-4 w-full max-w-32", c.align === "right" && "ml-auto")}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              {visible.map((row, i) => {
                const key = rowKey(row);
                const detail = renderDetail?.(row);
                const stripe = severity?.(row) ?? "none";
                return (
                  <Fragment key={key}>
                    <tr
                      data-row="true"
                      tabIndex={key === tabStop ? 0 : -1}
                      onFocus={() => setActiveKey(key)}
                      onKeyDown={(e) => onRowKeyDown(e, row)}
                      onClick={
                        onRowActivate &&
                        ((e) => {
                          if (!(e.target as HTMLElement).closest(INTERACTIVE)) onRowActivate(row);
                        })
                      }
                      className={cn(
                        "transition-colors hover:bg-[var(--teal-soft)]/40",
                        i % 2 === 1 ? "bg-slate-50/60" : "bg-white",
                        onRowActivate && "cursor-pointer",
                      )}
                    >
                      {columns.map((c, n) => (
                        <td
                          key={c.id}
                          className={cn(
                            "border-b border-slate-200 px-2 py-2 align-middle max-md:max-w-56",
                            EDGES,
                            c.align === "right" && "text-right",
                            c.className,
                            n === 0 && STRIPE[stripe],
                          )}
                        >
                          {c.cell ? c.cell(row) : (c.value?.(row) ?? "—")}
                        </td>
                      ))}
                    </tr>
                    {detail && (
                      <tr>
                        <td
                          colSpan={columns.length}
                          className="border-b border-line bg-surface-2 px-4 py-3"
                        >
                          {detail}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {/* Outside the table, so it stays in the middle of the card when the headings are wider than a phone. */}
          {showEmpty && <div className="sticky left-0">{empty}</div>}
        </div>
      )}

      {pageSize && sorted.length > pageSize && (
        <nav
          aria-label={`${label} pages`}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-line px-4 py-2 text-xs tabular-nums text-ink-2 print:hidden"
        >
          <span>
            Showing {(current - 1) * pageSize + 1}–{Math.min(current * pageSize, sorted.length)} of{" "}
            {sorted.length}
          </span>
          <span className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={current <= 1}
              onClick={() => setPage(current - 1)}
            >
              Previous
            </Button>
            Page {current} of {pages}
            <Button
              size="sm"
              variant="outline"
              disabled={current >= pages}
              onClick={() => setPage(current + 1)}
            >
              Next
            </Button>
          </span>
        </nav>
      )}
    </div>
  );
}
