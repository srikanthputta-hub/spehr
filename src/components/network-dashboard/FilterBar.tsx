import type { Dispatch } from "react";
import { HISTORY_DAYS, LIVE_WINDOWS, type HistoryWindow } from "@/lib/network-dashboard-search";
import { FACILITIES } from "./tokens";
import { hasFilters, type FilterAction, type Filters } from "./store";
import { Swatch } from "./ChartCard";

const group =
  "inline-flex h-8 max-w-full overflow-x-auto rounded-md border border-nd-line bg-nd-card";
const seg =
  "inline-flex flex-none items-center gap-1.5 whitespace-nowrap border-r border-nd-line px-2.5 text-[max(0.78125rem,11px)] font-medium text-nd-ink-2 -outline-offset-2 last:border-0 hover:bg-nd-hover aria-pressed:bg-nd-mark-soft aria-pressed:font-semibold aria-pressed:text-nd-ink";
const select =
  "h-8 min-w-0 max-w-[190px] flex-1 rounded-md border border-nd-line bg-nd-card px-2 text-[max(0.78125rem,11px)] font-medium disabled:cursor-not-allowed disabled:opacity-55 sm:flex-none";

export function FilterBar({
  filters: f,
  dispatch,
  departments,
  payers,
  windowOnly = false,
  history = false,
}: {
  filters: Filters;
  dispatch: Dispatch<FilterAction>;
  departments: string[];
  payers: string[];
  /** For a page that has its own facility picker. */
  windowOnly?: boolean;
  /** 7 or 30 days: the snapshots carry facility only, so the other two menus rest. */
  history?: boolean;
}) {
  return (
    <div className="z-20 flex flex-wrap items-center gap-2 bg-nd-bg py-3 min-[1100px]:sticky min-[1100px]:top-0">
      <div role="group" aria-label="Time window" className={group}>
        {LIVE_WINDOWS.map((w) => (
          <button
            key={w}
            type="button"
            className={seg}
            aria-pressed={f.win === w}
            onClick={() => dispatch({ type: "window", win: w })}
          >
            Last {w}h
          </button>
        ))}
        {(Object.keys(HISTORY_DAYS) as HistoryWindow[]).map((w) => (
          <button
            key={w}
            type="button"
            className={seg}
            aria-pressed={f.win === w}
            onClick={() => dispatch({ type: "window", win: w })}
          >
            {HISTORY_DAYS[w]} days
          </button>
        ))}
      </div>
      {!windowOnly && (
        <>
          <div role="group" aria-label="Facilities" className={group}>
            <button
              type="button"
              className={seg}
              aria-pressed={!f.fac}
              onClick={() => dispatch({ type: "allFacilities" })}
            >
              All facilities
            </button>
            {FACILITIES.map((x) => (
              <button
                key={x.key}
                type="button"
                className={seg}
                title={x.name}
                aria-pressed={!!f.fac?.includes(x.key)}
                onClick={() => dispatch({ type: "toggleFacility", key: x.key })}
              >
                <Swatch color={x.color} />
                {x.short}
              </button>
            ))}
          </div>
          <select
            aria-label="Department"
            disabled={history}
            title={
              history
                ? "History is kept by facility. Choose 24 hours or less to filter."
                : undefined
            }
            className={`${select} ${f.dept ? "!bg-nd-mark-soft font-semibold" : ""}`}
            value={f.dept ?? ""}
            onChange={(e) =>
              e.target.value !== (f.dept ?? "") &&
              dispatch({ type: "dept", dept: e.target.value || null })
            }
          >
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
          <select
            aria-label="Payer"
            disabled={history}
            title={
              history
                ? "History is kept by facility. Choose 24 hours or less to filter."
                : undefined
            }
            className={`${select} ${f.payer ? "!bg-nd-mark-soft font-semibold" : ""}`}
            value={f.payer ?? ""}
            onChange={(e) =>
              e.target.value !== (f.payer ?? "") &&
              dispatch({ type: "payer", payer: e.target.value || null })
            }
          >
            <option value="">All payers</option>
            {payers.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </>
      )}
      {hasFilters(f) && (
        <button
          type="button"
          onClick={() => dispatch({ type: "clear" })}
          className="rounded p-1 text-xs font-semibold text-nd-accent hover:underline"
        >
          Clear filters
        </button>
      )}
    </div>
  );
}
