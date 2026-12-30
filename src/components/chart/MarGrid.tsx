import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatDate } from "@/lib/format";
import { useChart, useMinuteClock } from "@/components/chart/chart-context";
import { DataGate, EmptyLine } from "@/components/chart/DataGate";
import {
  blockingAlert,
  dosesFor,
  GRACE_MS,
  isDueNow,
  marGrid,
  marKind,
  marSections,
  orderState,
  type MarGrid as Grid,
} from "@/components/chart/logic/mar";
import { clock, DOSE, MarRow } from "@/components/chart/MarRow";
import { anchorOffset, groupClass, thClass } from "@/components/chart/styles";
import type { MedOrderRow } from "@/components/chart/types";
import { Section } from "@/components/chart/WidgetHeader";
import { InlineError } from "@/components/common/InlineError";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const COLUMNS = 12;
const ZOOMS = [1, 2, 4];

type Show = "all" | "due" | "scheduled" | "prn" | "continuous";
const SHOW: { key: Show; label: string }[] = [
  { key: "all", label: "All" },
  { key: "due", label: "Due" },
  { key: "scheduled", label: "Scheduled" },
  { key: "prn", label: "As needed" },
  { key: "continuous", label: "Continuous" },
];

function Group({
  id,
  title,
  rows,
  grid,
  now,
}: {
  id?: string;
  title: string;
  rows: MedOrderRow[];
  grid: Grid;
  now: number;
}) {
  if (rows.length === 0) return null;
  return (
    <tbody id={id} className={anchorOffset}>
      <tr>
        <th colSpan={COLUMNS + 1} scope="rowgroup" className={groupClass}>
          <span className="sticky left-2">{title}</span>
        </th>
      </tr>
      {rows.map((m) => (
        <MarRow key={m.id} m={m} grid={grid} now={now} />
      ))}
    </tbody>
  );
}

/** Doses given and due per order under the hours of the day, with the reason beside every order that was held or rejected. */
export function MarSection({ actions, visit }: { actions?: ReactNode; visit?: number }) {
  const { meds, doses, alerts, dischargedAt } = useChart();
  const now = useMinuteClock();
  const [show, setShow] = useState<Show>("all");
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(0);
  // A link to a part of the record must find it, whatever was filtered away before.
  useEffect(() => setShow("all"), [visit]);
  const anchor = dischargedAt ?? now;
  const grid = useMemo(() => marGrid(anchor, zoom, COLUMNS, page), [anchor, zoom, page]);

  const all = marSections(meds.rows ?? []);
  const onHold = (m: MedOrderRow) =>
    orderState(m) === "held" || !!blockingAlert(m, alerts.rows ?? []);
  const due = (m: MedOrderRow) =>
    isDueNow(
      dosesFor(m, now, now + GRACE_MS, {
        repeats: doses.error ? null : doses.rows,
        alerts: alerts.rows ?? [],
        stop: dischargedAt,
      }),
      now,
    );
  const matches = (m: MedOrderRow, s: Show) =>
    s === "all" || (s === "due" ? due(m) : marKind(m) === s);
  const orders = [...all.current, ...all.stopped];
  const filters = SHOW.map((s) => ({
    ...s,
    count: orders.filter((m) => matches(m, s.key)).length,
  })).filter((s) => s.key !== "continuous" || s.count > 0);
  const current = all.current.filter((m) => matches(m, show));
  const active = current.filter((m) => !onHold(m));
  const stopped = all.stopped.filter((m) => matches(m, show));

  const box = useRef<HTMLDivElement>(null);
  const loaded = meds.rows !== null;
  useEffect(() => {
    // On a narrow screen the time now starts in view, with what is due next beside it.
    const el = box.current;
    const col = el?.querySelector<HTMLElement>("[data-now]");
    if (el && col) el.scrollLeft = col.offsetLeft - el.clientWidth + col.offsetWidth * 2.5;
  }, [grid, loaded]);
  const crossesDay = formatDate(grid.slots[0]) !== formatDate(grid.end - 1);

  return (
    <Section id="mar" title="Medication administration record" actions={actions}>
      {doses.error && (
        <div className="p-2">
          <InlineError
            message="Repeat doses could not be read. Doses already given may be missing here, and due times are not shown."
            onRetry={doses.reload}
          />
        </div>
      )}
      <DataGate
        data={{ ...meds, rows: meds.rows && orders }}
        what="Medication orders"
        empty="No medication has been ordered during this admission."
      >
        {() => (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-2 py-1 print:hidden">
              <div role="group" aria-label="Show orders" className="flex flex-wrap gap-1">
                {filters.map((s) => (
                  <Button
                    key={s.key}
                    size="sm"
                    variant={show === s.key ? "default" : "outline"}
                    aria-pressed={show === s.key}
                    onClick={() => setShow(s.key)}
                  >
                    {s.label} {s.count}
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <label className="mr-1 flex items-center gap-1 text-xs text-ink-2">
                  Column
                  <select
                    value={zoom}
                    onChange={(e) => {
                      setZoom(Number(e.target.value));
                      setPage(0);
                    }}
                    className="h-7 rounded-md border border-line-strong bg-surface px-1 text-ink"
                  >
                    {ZOOMS.map((z) => (
                      <option key={z} value={z}>
                        {z} h
                      </option>
                    ))}
                  </select>
                </label>
                <Button size="sm" variant="outline" onClick={() => setPage(page - 1)}>
                  <ChevronLeft aria-hidden /> Earlier
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page === 0}
                  onClick={() => setPage(0)}
                >
                  {dischargedAt === null ? "Now" : "Discharge"}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setPage(page + 1)}>
                  Later <ChevronRight aria-hidden />
                </Button>
              </div>
            </div>
            {current.length + stopped.length === 0 ? (
              <EmptyLine>
                {show === "due"
                  ? "Nothing is due within the hour and no calculated time has passed uncharted."
                  : "No order of this kind."}
              </EmptyLine>
            ) : (
              <div
                ref={box}
                className="relative overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label="Administration grid"
              >
                <table className="w-full border-separate border-spacing-0" data-testid="mar-grid">
                  <thead>
                    <tr>
                      <th
                        className={cn(thClass, "sticky left-0 z-[2] border-r border-r-line-strong")}
                      >
                        {crossesDay
                          ? `${formatDate(grid.slots[0]).slice(0, 6)} to ${formatDate(grid.end - 1)}`
                          : formatDate(grid.slots[0])}
                        , UTC
                      </th>
                      {grid.slots.map((s, i) => {
                        const isNow = now >= s && now < s + grid.colMs;
                        const newDay = i === 0 || formatDate(s) !== formatDate(grid.slots[i - 1]);
                        return (
                          <th
                            key={s}
                            scope="col"
                            data-now={isNow || undefined}
                            className={cn(
                              thClass,
                              "border-r border-r-line px-1 py-0.5 tabular-nums",
                              isNow && "border-b-2 border-b-teal bg-info-soft text-ink",
                            )}
                          >
                            {clock(s)}
                            <span className="block font-normal">
                              {isNow
                                ? `Now ${clock(now)}`
                                : crossesDay && newDay
                                  ? formatDate(s).slice(0, 6)
                                  : "\u00a0"}
                            </span>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <Group
                    title="Held: do not give"
                    rows={current.filter(onHold)}
                    grid={grid}
                    now={now}
                  />
                  <Group
                    title="Scheduled"
                    rows={active.filter((m) => marKind(m) === "scheduled")}
                    grid={grid}
                    now={now}
                  />
                  <Group
                    title="As needed"
                    rows={active.filter((m) => marKind(m) === "prn")}
                    grid={grid}
                    now={now}
                  />
                  <Group
                    title="Continuous"
                    rows={active.filter((m) => marKind(m) === "continuous")}
                    grid={grid}
                    now={now}
                  />
                  <Group
                    id="not-given"
                    title="Rejected or stopped"
                    rows={stopped}
                    grid={grid}
                    now={now}
                  />
                </table>
              </div>
            )}
            <Legend />
          </>
        )}
      </DataGate>
    </Section>
  );
}

const LEGEND = [
  ["given", "with the giver's initials"],
  ["due", "at the time shown"],
  ["not-charted", "the time passed with nothing on file"],
  ["unverified", "waits for a pharmacist"],
  ["held", "a safety alert is open"],
] as const;

function Legend() {
  return (
    <div className="border-t border-line px-2 py-1 text-xs text-ink-3">
      <ul aria-label="Legend" className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {LEGEND.map(([state, meaning]) => (
          <li key={state} className="flex items-center gap-1">
            <span
              className={cn("rounded-sm border px-1 text-2xs font-semibold", DOSE[state].className)}
            >
              {DOSE[state].label}
            </span>
            {meaning}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="h-3.5 w-px bg-teal" /> time now
        </li>
      </ul>
      <p className="mt-1">
        Due times are calculated from the ordered frequency and the last dose recorded, the first
        one an hour after the order. Not charted does not mean that the dose was missed. As-needed
        orders have no calculated times.
      </p>
    </div>
  );
}
