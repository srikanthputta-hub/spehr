import type { ReactNode } from "react";

/** Grid of shaded cells. The row label is the control that filters; cells explain themselves on hover. */
export function Heatmap({
  rows,
  columns,
  value,
  cellTitle,
  onRow,
  dimRow,
  dimColumn,
  numbers = false,
  labelWidth = 96,
  rowHeight = 30,
}: {
  rows: { key: string; label: string; title?: string }[];
  columns: { key: string; head?: ReactNode; foot?: string }[];
  value: (row: string, col: string) => number;
  cellTitle: (row: string, col: string, v: number) => string;
  /** Without it the row label is plain text. */
  onRow?: (key: string) => void;
  dimRow?: (key: string) => boolean;
  dimColumn?: (key: string) => boolean;
  numbers?: boolean;
  labelWidth?: number;
  rowHeight?: number;
}) {
  const max = Math.max(1, ...rows.flatMap((r) => columns.map((c) => value(r.key, c.key))));
  const grid = {
    gridTemplateColumns: `minmax(0, ${labelWidth}px) repeat(${columns.length}, minmax(0, 1fr))`,
  };
  const has = (k: "head" | "foot") => columns.some((c) => c[k]);
  return (
    <div className="text-xs">
      {has("head") && (
        <div className="mb-1 grid items-end gap-0.5 text-center text-nd-ink-2" style={grid}>
          <span />
          {columns.map((c) => (
            <span key={c.key} className={dimColumn?.(c.key) ? "opacity-30" : ""}>
              {c.head}
            </span>
          ))}
        </div>
      )}
      {rows.map((r) => (
        <div
          key={r.key}
          className={`mb-0.5 grid gap-0.5 ${dimRow?.(r.key) ? "opacity-30" : ""}`}
          style={{ ...grid, height: rowHeight - 2 }}
        >
          {onRow ? (
            <button
              type="button"
              onClick={() => onRow(r.key)}
              title={r.title ?? r.label}
              aria-label={`${r.label}. Filter the page`}
              className="truncate rounded text-left hover:bg-nd-hover"
            >
              {r.label}
            </button>
          ) : (
            <span title={r.title ?? r.label} className="self-center truncate">
              {r.label}
            </span>
          )}
          {columns.map((c) => {
            const v = value(r.key, c.key);
            const p = v ? 14 + (86 * v) / max : 0;
            return (
              <div
                key={c.key}
                aria-hidden
                title={cellTitle(r.key, c.key, v)}
                className={`grid place-items-center rounded-[3px] font-semibold tabular-nums ${
                  dimColumn?.(c.key) ? "opacity-30" : ""
                }`}
                style={{
                  background: v
                    ? `color-mix(in oklab, var(--nd-mark) ${p.toFixed(0)}%, var(--nd-card))`
                    : "var(--nd-hover)",
                  color: p > 58 ? "var(--nd-card)" : "var(--nd-ink)",
                }}
              >
                {numbers && v ? v : null}
              </div>
            );
          })}
        </div>
      ))}
      {has("foot") && (
        <div className="mt-1 grid gap-0.5 text-[11px] text-nd-ink-2" style={grid} aria-hidden>
          <span />
          {columns.map((c) => (
            <span key={c.key} className="relative h-4">
              {c.foot && <span className="absolute right-0 whitespace-nowrap">{c.foot}</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
