import { useEffect, useMemo, useRef } from "react";
import { formatCellTime, formatTime } from "@/lib/format";
import { listName } from "@/lib/patient-name";
import { buildShift, SHIFT_HOURS, type ShiftItem } from "@/lib/shift-grid";
import type { UnitData, UnitPatient } from "@/lib/worklist-data";
import type { DoseRow, TaskRow } from "@/lib/worklists";
import { cn } from "@/lib/utils";
import { ListBar, Nothing, PatientLink, TD, TH } from "./parts";

const HOUR = 3_600_000;

/** The word beside an item, and its colour when it needs somebody. */
const STATE: Record<ShiftItem["state"], { word: string; className?: string }> = {
  given: { word: "Given", className: "text-ink-3" },
  done: { word: "Done", className: "text-ink-3" },
  due: { word: "" },
  overdue: { word: "Overdue", className: "font-semibold text-critical" },
  unverified: { word: "Not verified", className: "text-warning" },
  held: { word: "Held", className: "font-semibold text-critical" },
  "when-needed": { word: "When needed", className: "text-ink-2" },
  "check-chart": { word: "Check the chart", className: "text-warning" },
};

function Items({
  items,
  now,
  clock = false,
}: {
  items: ShiftItem[];
  now: number;
  /** The column says which hour of which day it is, so the time alone is enough. */
  clock?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="space-y-1">
      {items.map((i) => {
        const finished = i.state === "given" || i.state === "done";
        const { word, className } = STATE[i.state];
        const at = i.at !== null && formatCellTime(i.at, clock ? i.at : now);
        const collect = i.kind === "specimen" && "Collect";
        return (
          <li key={i.id} data-state={i.state} className={cn("leading-4", finished && "text-ink-3")}>
            {(at || word || collect) && (
              <span className="block whitespace-nowrap text-xs">
                {at} {collect} <span className={className}>{word}</span>
              </span>
            )}
            <span className={cn(!finished && "font-semibold")}>{i.name}</span>
            {i.detail && <span className="text-xs"> {i.detail}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** The shift at a glance: patients down, hours across, each medicine, specimen and task at its hour. */
export function ShiftView({
  patients,
  unit,
  doses,
  tasks,
  now,
}: {
  patients: UnitPatient[];
  unit: UnitData;
  doses: DoseRow[];
  tasks: TaskRow[];
  now: number;
}) {
  const grid = useMemo(
    () =>
      buildShift({
        mrns: patients.map((p) => p.mrn),
        orders: unit.orders,
        given: unit.given,
        doses,
        tasks,
        now,
      }),
    [patients, unit, doses, tasks, now],
  );
  const box = useRef<HTMLDivElement>(null);
  const { start } = grid;
  useEffect(() => {
    // Open an hour or two before the present one. A phone starts at the late work instead.
    const current = box.current?.querySelector<HTMLElement>("[data-now]");
    if (box.current && current && box.current.clientWidth > 700)
      box.current.scrollLeft = Math.max(0, current.offsetLeft - 420);
  }, [start]);

  if (patients.length === 0) return <Nothing>No patient is admitted to this unit.</Nothing>;
  const byMrn = new Map(patients.map((p) => [p.mrn, p]));
  const isNow = (h: number) => now >= h && now < h + HOUR;
  const anyLate = grid.rows.some((r) => r.overdue.length > 0);
  const anyUntimed = grid.rows.some((r) => r.untimed.length > 0);
  const sticky = "sticky left-0 z-[1] border-r border-r-line-strong";
  // On a wide screen the late work stays in view beside the patient, whatever hour is looked at.
  const late = "border-r border-r-line-strong md:sticky md:left-[150px] md:z-[1]";
  return (
    <>
      <ListBar>
        Shift {formatCellTime(start, start)} to {formatTime(start + SHIFT_HOURS * HOUR)}. Later
        doses are counted from the last one given, so they move when a dose is late.
      </ListBar>
      <div ref={box} className="relative overflow-x-auto">
        <table
          aria-label="Shift by hour"
          className="w-full border-separate border-spacing-0 bg-surface text-sm tabular-nums text-ink"
        >
          <thead>
            <tr>
              <th className={cn(TH, sticky, "z-[2] w-[150px] min-w-[150px]")}>Patient</th>
              {anyLate && <th className={cn(TH, late, "z-[2] min-w-[150px]")}>Overdue</th>}
              {grid.hours.map((h) => (
                <th
                  key={h}
                  data-now={isNow(h) || undefined}
                  className={cn(TH, isNow(h) && "bg-teal-soft text-ink")}
                >
                  {formatCellTime(h, h)}
                  {isNow(h) && " now"}
                </th>
              ))}
              {anyUntimed && <th className={TH}>No set time</th>}
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((r) => {
              const p = byMrn.get(r.mrn);
              return (
                <tr key={r.mrn}>
                  <td className={cn(TD, sticky, "bg-surface py-1 align-top leading-4")}>
                    <span className="block font-semibold">{p?.room ?? "No bed"}</span>
                    <PatientLink mrn={r.mrn} name={listName(p, r.mrn)} />
                  </td>
                  {anyLate && (
                    <td className={cn(TD, late, "bg-surface py-1 align-top")}>
                      <Items items={r.overdue} now={now} />
                    </td>
                  )}
                  {r.hours.map((items, i) => (
                    <td
                      key={grid.hours[i]}
                      className={cn(
                        TD,
                        "border-l border-l-line py-1 align-top",
                        items.length > 0 && "min-w-[120px]",
                        isNow(grid.hours[i]) && "bg-teal-soft/50",
                      )}
                    >
                      <Items items={items} now={now} clock />
                    </td>
                  ))}
                  {anyUntimed && (
                    <td className={cn(TD, "min-w-[140px] border-l border-l-line py-1 align-top")}>
                      <Items items={r.untimed} now={now} />
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
