import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown, Columns3, Download, Rows3, Rows4 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { InlineError } from "@/components/common/InlineError";
import {
  MIN_COLUMN_WIDTH,
  NO_PREFS,
  filterRows,
  nextSort,
  parsePrefs,
  prefsKey,
  sortRows,
  toCsv,
  type CellValue,
  type Density,
  type SortState,
  type TablePrefs,
} from "@/lib/data-table";
import { cn } from "@/lib/utils";

export interface DataTableColumn<T> {
  id: string;
  /** Column name, in the header, the column menu and the CSV. */
  header: string;
  /** Shown after the name in the header, e.g. an InfoHint. */
  hint?: ReactNode;
  /** What the cell shows. Without it the cell shows `value`. */
  cell?: (row: T) => ReactNode;
  /** The plain value used to sort, filter and export. A column without one (buttons) does none of these. */
  value?: (row: T) => CellValue;
  /** Text for the filter and the CSV when it differs from the sort value, e.g. a formatted date. */
  text?: (row: T) => CellValue;
  align?: "left" | "right";
  className?: string;
  /** False for a column that must stay, such as the patient's name. */
  hideable?: boolean;
}

export interface DataTableProps<T> {
  /** Names the table's remembered layout in this browser. */
  id: string;
  /** Accessible name. */
  label: string;
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  /** Why the rows could not be read. Rows already on screen stay, under the message. */
  error?: string | null;
  onRetry?: () => void;
  /** Shown when there are no rows at all. */
  empty: ReactNode;
  /** Placeholder of the filter box; leave out when the screen has its own search. */
  filter?: string;
  /** Extra controls at the start of the toolbar. */
  toolbar?: ReactNode;
  /** File name of the CSV export, without date or extension. Leave out for no export. */
  csvName?: string;
  initialSort?: SortState;
  defaultDensity?: Density;
  /** Rows per page. All rows are sorted and filtered before they are split. */
  pageSize?: number;
  /** Runs on a click on the row or Enter while it has focus. */
  onRowActivate?: (row: T) => void;
  /** The row whose details are open beside the table. */
  selectedKey?: string | null;
  /** A red or amber stripe at the start of the row. It must repeat what the row also says in words. */
  severity?: (row: T) => "critical" | "warning" | "none";
  /** A full-width row under this one, e.g. an edit form. */
  renderDetail?: (row: T) => ReactNode;
  className?: string;
  /** Classes of the scrolling area, e.g. a height. */
  scrollClassName?: string;
}

const STRIPE = {
  critical: "border-l-4 border-l-critical",
  warning: "border-l-4 border-l-warning",
  none: "",
};
const FOCUS_ROW = 'tr[data-row="true"]';
const INTERACTIVE = "a, button, input, select, textarea, label, [role=menuitem]";

/** Layout remembered per table in this browser. Read after mount, so the server's markup matches the first render. */
function useTablePrefs(id: string) {
  const [prefs, setPrefs] = useState<TablePrefs>(NO_PREFS);
  useEffect(() => {
    try {
      setPrefs(parsePrefs(window.localStorage.getItem(prefsKey(id))));
    } catch {
      /* storage blocked: the layout lasts until the page is left */
    }
  }, [id]);
  const update = useCallback(
    (change: (p: TablePrefs) => TablePrefs, save = true) =>
      setPrefs((current) => {
        const next = change(current);
        if (save) {
          try {
            window.localStorage.setItem(prefsKey(id), JSON.stringify(next));
          } catch {
            /* storage blocked */
          }
        }
        return next;
      }),
    [id],
  );
  return [prefs, update] as const;
}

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
 * The app's one data table: sticky header, sorting, filter, column show/hide and resize, density, CSV and the loading,
 * empty and error states.
 *
 * Keyboard: Tab reaches the header buttons and one row; arrow keys, Home and End move between rows and Enter opens the
 * row. On a header, Alt+Left and Alt+Right change the column's width.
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
  filter,
  toolbar,
  csvName,
  initialSort = null,
  defaultDensity = "compact",
  pageSize,
  onRowActivate,
  selectedKey,
  severity,
  renderDetail,
  className,
  scrollClassName,
}: DataTableProps<T>) {
  const [prefs, updatePrefs] = useTablePrefs(id);
  const [sort, setSort] = useState<SortState>(initialSort);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  const density = prefs.density ?? defaultDensity;
  const shown = columns.filter((c) => c.hideable === false || !prefs.hidden.includes(c.id));
  const resized = shown.some((c) => prefs.widths[c.id]);

  const matching = useMemo(
    () =>
      filterRows(
        rows,
        columns.flatMap((c) => c.text ?? c.value ?? []),
        query,
      ),
    [rows, columns, query],
  );
  const sorted = useMemo(
    () =>
      sort
        ? sortRows(matching, columns.find((c) => c.id === sort.column)?.value, sort.direction)
        : matching,
    [matching, columns, sort],
  );
  const pages = pageSize ? Math.max(1, Math.ceil(sorted.length / pageSize)) : 1;
  const current = Math.min(page, pages);
  const visible = pageSize ? sorted.slice((current - 1) * pageSize, current * pageSize) : sorted;
  // The one row Tab stops at: the last one used, or the first.
  const tabStop = visible.some((r) => rowKey(r) === activeKey)
    ? activeKey
    : visible[0] && rowKey(visible[0]);

  /** Fixes every column at its present width, then applies `change` to one of them. */
  const resize = (columnId: string, change: (width: number) => number, save: boolean) => {
    const present: Record<string, number> = {};
    tableRef.current?.querySelectorAll<HTMLElement>("th[data-column]").forEach((th) => {
      present[th.dataset.column!] = Math.round(th.getBoundingClientRect().width);
    });
    updatePrefs((p) => {
      const widths = { ...present, ...p.widths };
      widths[columnId] = Math.max(MIN_COLUMN_WIDTH, Math.round(change(widths[columnId])));
      return { ...p, widths };
    }, save);
  };

  const startResize = (e: PointerEvent<HTMLElement>, columnId: string) => {
    e.preventDefault();
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startWidth = handle.closest("th")!.getBoundingClientRect().width;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) =>
      resize(columnId, () => startWidth + ev.clientX - startX, false);
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      updatePrefs((p) => p);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  };

  const onHeaderKeyDown = (e: KeyboardEvent, columnId: string) => {
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    resize(columnId, (w) => w + (e.key === "ArrowLeft" ? -16 : 16), true);
  };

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
    const cols = shown.filter((c) => c.text ?? c.value);
    downloadCsv(
      csvName!,
      toCsv(
        cols.map((c) => c.header),
        sorted.map((r) => cols.map((c) => (c.text ?? c.value)!(r))),
      ),
    );
  };

  const cellPad = density === "compact" ? "h-7 px-2 py-0.5" : "h-8 px-2 py-1.5";
  const showSkeleton = loading && rows.length === 0 && !error;
  const showEmpty = !showSkeleton && !error && visible.length === 0;
  const hiddenCount = columns.length - shown.length;

  return (
    <div className={cn("min-w-0", className)} data-testid={`table-${id}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-2 py-1 print:hidden">
        {toolbar}
        {filter && (
          <Input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder={filter}
            aria-label={`Filter ${label}`}
            className="h-7 w-full text-xs sm:w-64"
          />
        )}
        <span role="status" className="text-xs tabular-nums text-ink-3">
          {showSkeleton
            ? "Loading…"
            : error && rows.length === 0
              ? ""
              : query.trim()
                ? `${sorted.length} of ${rows.length} rows`
                : `${rows.length} ${rows.length === 1 ? "row" : "rows"}`}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" className="gap-1.5 px-2">
                <Columns3 aria-hidden /> Columns{hiddenCount > 0 && ` (${hiddenCount} hidden)`}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Show columns</DropdownMenuLabel>
              {columns.map((c) => (
                <DropdownMenuCheckboxItem
                  key={c.id}
                  checked={shown.includes(c)}
                  // The last visible column stays: a table with none has no way to be read.
                  disabled={c.hideable === false || (shown.length === 1 && shown[0] === c)}
                  onSelect={(e) => e.preventDefault()}
                  onCheckedChange={(on) =>
                    updatePrefs((p) => ({
                      ...p,
                      hidden: on ? p.hidden.filter((h) => h !== c.id) : [...p.hidden, c.id],
                    }))
                  }
                >
                  {c.header}
                </DropdownMenuCheckboxItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => updatePrefs((p) => ({ ...p, hidden: [], widths: {} }))}
              >
                Reset columns
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            size="sm"
            variant="ghost"
            className="px-2"
            aria-label="Compact rows"
            aria-pressed={density === "compact"}
            title={density === "compact" ? "Use comfortable rows" : "Use compact rows"}
            onClick={() =>
              updatePrefs((p) => ({
                ...p,
                density: density === "compact" ? "comfortable" : "compact",
              }))
            }
          >
            {density === "compact" ? <Rows4 aria-hidden /> : <Rows3 aria-hidden />}
          </Button>
          {csvName && (
            <Button
              size="sm"
              variant="ghost"
              className="gap-1.5 px-2"
              onClick={exportCsv}
              disabled={sorted.length === 0}
              title="Download the rows and columns shown here as CSV"
            >
              <Download aria-hidden /> CSV
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3">
          <InlineError message={error} onRetry={onRetry} />
        </div>
      )}

      <div className={cn("scroll-feed relative", scrollClassName)}>
        <table
          ref={tableRef}
          aria-label={label}
          aria-busy={loading}
          className="w-full border-separate border-spacing-0 text-left text-sm tabular-nums text-ink-2"
          style={
            resized
              ? {
                  tableLayout: "fixed",
                  width: shown.reduce((sum, c) => sum + (prefs.widths[c.id] ?? 120), 0),
                }
              : undefined
          }
        >
          <thead>
            <tr>
              {shown.map((c) => {
                const direction = sort?.column === c.id ? sort.direction : null;
                const Arrow =
                  direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ChevronsUpDown;
                return (
                  <th
                    key={c.id}
                    scope="col"
                    data-column={c.id}
                    aria-sort={
                      !c.value
                        ? undefined
                        : direction === "asc"
                          ? "ascending"
                          : direction === "desc"
                            ? "descending"
                            : "none"
                    }
                    style={resized ? { width: prefs.widths[c.id] ?? 120 } : undefined}
                    className={cn(
                      "group/th sticky top-0 z-10 whitespace-nowrap border-b border-line-strong bg-surface-3 px-2 py-1 text-xs font-semibold text-ink-2",
                      c.align === "right" && "text-right",
                      resized && "overflow-hidden text-ellipsis",
                    )}
                  >
                    <span className="inline-flex items-center gap-1">
                      {c.value ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSort(nextSort(sort, c.id));
                            setPage(1);
                          }}
                          onKeyDown={(e) => onHeaderKeyDown(e, c.id)}
                          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                          className="-mx-1 inline-flex items-center gap-1 rounded px-1 md:min-h-6 hover:text-ink"
                        >
                          {c.header}
                          <Arrow
                            aria-hidden
                            className={cn("h-3.5 w-3.5 shrink-0", !direction && "opacity-50")}
                          />
                        </button>
                      ) : (
                        c.header
                      )}
                      {c.hint}
                    </span>
                    {/* Pointer only; the keyboard equivalent is Alt+arrow on the header button. */}
                    <span
                      aria-hidden
                      onPointerDown={(e) => startResize(e, c.id)}
                      className="absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none border-r-2 border-transparent hover:border-teal print:hidden"
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {showSkeleton &&
              Array.from({ length: 6 }, (_, r) => (
                <tr key={r} aria-hidden>
                  {shown.map((c) => (
                    <td key={c.id} className={cn("border-b border-line", cellPad)}>
                      <Skeleton className="h-4 w-full max-w-40" />
                    </td>
                  ))}
                </tr>
              ))}
            {showEmpty && (
              <tr>
                <td colSpan={shown.length} className="p-0">
                  {query.trim() && rows.length > 0 ? (
                    <p className="px-3 py-8 text-center text-sm text-ink-3">
                      No row matches “{query.trim()}”.
                    </p>
                  ) : (
                    empty
                  )}
                </td>
              </tr>
            )}
            {visible.map((row) => {
              const key = rowKey(row);
              const detail = renderDetail?.(row);
              const stripe = severity?.(row) ?? "none";
              return (
                <Fragment key={key}>
                  <tr
                    data-row="true"
                    tabIndex={key === tabStop ? 0 : -1}
                    aria-current={selectedKey === key || undefined}
                    onFocus={() => setActiveKey(key)}
                    onKeyDown={(e) => onRowKeyDown(e, row)}
                    onClick={
                      onRowActivate &&
                      ((e) => {
                        if (!(e.target as HTMLElement).closest(INTERACTIVE)) onRowActivate(row);
                      })
                    }
                    className={cn(
                      "hover:bg-teal-soft",
                      selectedKey === key ? "bg-teal-soft" : "bg-surface",
                      onRowActivate && "cursor-pointer",
                    )}
                  >
                    {shown.map((c, n) => (
                      <td
                        key={c.id}
                        className={cn(
                          "border-b border-line align-middle",
                          cellPad,
                          c.align === "right" && "text-right",
                          resized && "overflow-hidden text-ellipsis",
                          c.className,
                          n === 0 && STRIPE[stripe],
                          n === 0 && stripe !== "none" && "pl-2",
                        )}
                      >
                        {c.cell ? c.cell(row) : (c.value?.(row) ?? "—")}
                      </td>
                    ))}
                  </tr>
                  {detail && (
                    <tr>
                      <td
                        colSpan={shown.length}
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
      </div>

      {pageSize && sorted.length > pageSize && (
        <nav
          aria-label={`${label} pages`}
          className="flex items-center justify-between gap-3 border-t border-line px-3 py-2 text-xs tabular-nums text-ink-2 print:hidden"
        >
          <span>
            Showing {(current - 1) * pageSize + 1}–{Math.min(current * pageSize, sorted.length)} of{" "}
            {sorted.length}
          </span>
          <span className="flex items-center gap-1.5">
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
