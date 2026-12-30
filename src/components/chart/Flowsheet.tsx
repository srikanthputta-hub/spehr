import { useId } from "react";
import type { ReactNode } from "react";
import { FLAG_WORDS, GRID_FLAG } from "@/components/chart/logic/flowsheet";
import type { ResultFlag } from "@/components/chart/logic/results";
import { criticalText, groupClass, tdClass, thClass, warningText } from "@/components/chart/styles";
import type { VitalFlag } from "@/lib/vitals";
import { cn } from "@/lib/utils";

export interface FlowCell {
  /** What identifies the value to `onCell`. */
  id: string;
  text: string;
  flag: ResultFlag | VitalFlag | null;
  /** The exact time and anything else said on hover and to a screen reader. */
  about: string;
}
export interface FlowRow {
  key: string;
  name: string;
  unit: string;
  ref: string;
  /** One per column; null where nothing was measured. */
  cells: (FlowCell | null)[];
}
export interface FlowColumn {
  key: string;
  /** The day, then the time. */
  day: string;
  time: string;
}

const isCritical = (flag: FlowCell["flag"]) => !!flag?.startsWith("critical");

/** Value and flag. The flag is always a letter or a word, never colour alone. */
function Value({ cell }: { cell: FlowCell }) {
  const flag = cell.flag && cell.flag !== "normal" ? cell.flag : null;
  return (
    <span
      className={cn(
        "tabular-nums",
        isCritical(flag) ? criticalText : flag ? warningText : "text-ink",
      )}
    >
      {cell.text}
      {flag && (
        <>
          <span aria-hidden> {GRID_FLAG[flag]}</span>
          <span className="sr-only"> {FLAG_WORDS[flag]}</span>
        </>
      )}
    </span>
  );
}

/**
 * Measurements down the side, times across, newest first. A row's name opens its trend; a value, where `onCell` is
 * given, its report. The names stay in view while the times scroll.
 */
export function Flowsheet({
  label,
  testId,
  nameHeader,
  columns,
  groups,
  selected,
  onRow,
  onCell,
}: {
  label: string;
  testId: string;
  nameHeader: string;
  columns: FlowColumn[];
  groups: { title: string | null; rows: FlowRow[] }[];
  /** Key of the row whose trend is open. */
  selected: string | null;
  onRow: (key: string) => void;
  onCell?: (row: string, cell: string) => void;
}) {
  const id = useId();
  const name = "sticky left-0 z-[1] border-r border-line-strong";
  return (
    <div
      className="relative overflow-x-auto"
      tabIndex={0}
      role="region"
      aria-label={`${label}, by time`}
    >
      <table
        aria-label={label}
        data-testid={testId}
        className="w-full border-separate border-spacing-0 text-left"
      >
        <thead>
          <tr>
            <th scope="col" className={cn(thClass, name, "min-w-36 align-bottom")}>
              {nameHeader}
            </th>
            <th scope="col" className={cn(thClass, "align-bottom max-md:hidden")}>
              Reference
            </th>
            <th
              scope="col"
              className={cn(thClass, "border-r border-r-line-strong align-bottom max-md:hidden")}
            >
              Unit
            </th>
            {columns.map((c, i) => {
              const newDay = i === 0 || c.day !== columns[i - 1].day;
              return (
                <th
                  key={c.key}
                  scope="col"
                  className={cn(
                    thClass,
                    "min-w-[74px] border-r border-r-line py-0.5 font-normal tabular-nums",
                    i === 0 && "text-ink",
                  )}
                >
                  <span className={newDay ? undefined : "sr-only"}>{c.day}</span>
                  {!newDay && <span aria-hidden>&nbsp;</span>}
                  <span className="block font-semibold">{c.time}</span>
                </th>
              );
            })}
            <th aria-hidden className={cn(thClass, "w-full p-0")} />
          </tr>
        </thead>
        {groups.map((g, n) => (
          <tbody key={g.title ?? n}>
            {g.title && (
              <tr>
                <th colSpan={columns.length + 4} scope="rowgroup" className={groupClass}>
                  <span className="sticky left-2">{g.title}</span>
                </th>
              </tr>
            )}
            {g.rows.map((r) => {
              const open = selected === r.key;
              return (
                <tr
                  key={r.key}
                  data-testid="flow-row"
                  className={open ? "bg-teal-soft" : "bg-surface"}
                >
                  <th
                    scope="row"
                    id={`${id}-${r.key}`}
                    className={cn(
                      tdClass,
                      name,
                      "p-0 font-normal",
                      open ? "bg-teal-soft" : "bg-surface",
                    )}
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      title={`Trend of ${r.name}`}
                      onClick={() => onRow(r.key)}
                      className="block min-h-7 w-full cursor-pointer px-2 text-left font-semibold outline-offset-[-2px] hover:text-teal hover:underline"
                    >
                      {r.name}
                      <span className="block pb-0.5 text-2xs font-normal text-ink-3 md:hidden">
                        {[r.ref, r.unit].filter(Boolean).join(" ") || "No reference range"}
                      </span>
                    </button>
                  </th>
                  <td className={cn(tdClass, "whitespace-nowrap text-xs text-ink-2 max-md:hidden")}>
                    {r.ref || "Not given"}
                  </td>
                  <td
                    className={cn(
                      tdClass,
                      "whitespace-nowrap border-r border-r-line-strong text-xs text-ink-2 max-md:hidden",
                    )}
                  >
                    {r.unit}
                  </td>
                  {r.cells.map((c, i) => (
                    <td
                      key={columns[i].key}
                      data-flag={c?.flag && c.flag !== "normal" ? c.flag : undefined}
                      className={cn(
                        tdClass,
                        "max-w-48 border-r border-r-line p-0 align-middle",
                        c && c.text.length <= 12 && "whitespace-nowrap",
                        c && isCritical(c.flag) && "bg-critical-soft",
                      )}
                    >
                      {c && (
                        <CellBody cell={c} onOpen={onCell && (() => onCell(r.key, c.id))}>
                          <Value cell={c} />
                        </CellBody>
                      )}
                    </td>
                  ))}
                  <td aria-hidden className={cn(tdClass, "p-0")} />
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function CellBody({
  cell,
  onOpen,
  children,
}: {
  cell: FlowCell;
  onOpen?: () => void;
  children: ReactNode;
}) {
  if (!onOpen)
    return (
      <span className="block px-2" title={cell.about}>
        {children}
      </span>
    );
  return (
    <button
      type="button"
      title={cell.about}
      onClick={onOpen}
      className="block min-h-7 w-full cursor-pointer px-2 text-left outline-offset-[-2px] hover:bg-teal-soft"
    >
      {children}
    </button>
  );
}

/** What the letters mean, under every flowsheet. */
export function FlagLegend({ children }: { children?: ReactNode }) {
  return (
    <p className="border-t border-line px-2 py-1 text-xs text-ink-3">
      H above and L below the reference range; HH and LL critical.
      {children && <> {children}</>}
    </p>
  );
}
