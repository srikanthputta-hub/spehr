import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatDate, formatDateTime, formatTime } from "@/lib/format";
import { MedStatusBadge } from "@/components/chart/badges";
import { useChart, useMinuteClock } from "@/components/chart/chart-context";
import { DataGate, EmptyLine } from "@/components/chart/DataGate";
import {
  alertFor,
  alertReason,
  blockingAlert,
  dosesFor,
  givenTimes,
  marGrid,
  marSections,
  medName,
  orderState,
  parseFrequency,
  slotDoses,
  type Dose,
  type DoseState,
  type MarGrid as Grid,
} from "@/components/chart/logic/mar";
import {
  anchorOffset,
  criticalText,
  smallButton,
  thClass,
  warningText,
} from "@/components/chart/styles";
import type { MedOrderRow } from "@/components/chart/types";
import { Card } from "@/components/chart/WidgetHeader";
import { InlineError } from "@/components/common/InlineError";
import { HistoryList } from "@/components/chart/HistoryList";
import { cn } from "@/lib/utils";

const COLUMNS = 12;
const ZOOMS = [1, 2, 4];

const DOSE: Record<DoseState, { label: string; className: string }> = {
  given: { label: "Given", className: "border-success/50 bg-success-soft text-foreground" },
  due: { label: "Due", className: "border-info/60 border-dashed bg-card text-foreground" },
  "not-charted": {
    label: "Not charted",
    className: "border-warning/60 bg-warning-soft text-foreground",
  },
  // The time it falls due; it cannot be given before a pharmacist has verified it.
  unverified: {
    label: "Unverified, due",
    className: "border-border border-dashed bg-muted text-foreground",
  },
  awaiting: { label: "Ordered", className: "border-border bg-muted text-foreground" },
  held: { label: "HELD", className: cn("border-critical bg-critical-soft", criticalText) },
  rejected: { label: "REJECTED", className: cn("border-critical bg-critical-soft", criticalText) },
  stopped: { label: "Stopped", className: "border-border bg-muted text-muted-foreground" },
};

const clock = (t: number) => formatTime(t).replace(" UTC", "");

function DoseChip({ dose, first }: { dose: Dose; first?: string }) {
  const d = DOSE[dose.state];
  const label = dose.state === "given" && first ? first : d.label;
  return (
    <span
      data-dose={dose.state}
      title={`${label} ${formatDateTime(dose.t)}`}
      className={cn(
        "block rounded-sm border px-1 py-0.5 text-center text-[11px] leading-tight",
        d.className,
      )}
    >
      {label}
      <br />
      <span className="font-mono tabular-nums">{clock(dose.t)}</span>
    </span>
  );
}

function MarRow({ m, grid, now }: { m: MedOrderRow; grid: Grid; now: number }) {
  const { alerts, doses, dischargedAt } = useChart();
  const repeats = doses.error ? null : doses.rows;
  const state = orderState(m);
  const cells = slotDoses(
    dosesFor(m, now, grid.end, { repeats, alerts: alerts.rows ?? [], stop: dischargedAt }),
    grid,
  );
  const stopped = state === "held" || state === "rejected";
  const alert = stopped
    ? alertFor(m, alerts.rows ?? [])
    : state === "active" || state === "awaiting"
      ? blockingAlert(m, alerts.rows ?? [])
      : null;
  const lastRepeat = (doses.rows ?? [])
    .filter((d) => d.medication_order_id === m.id && d.given_at)
    .sort((a, b) => Date.parse(b.given_at!) - Date.parse(a.given_at!))[0];
  const count = givenTimes(m, doses.rows).length;
  const f = parseFrequency(m.frequency);
  return (
    <tr data-testid="mar-row" data-state={state}>
      <th
        scope="row"
        className="sticky left-0 z-[1] w-[150px] min-w-[150px] border-b border-r border-border bg-card px-2 py-2 text-left align-top font-normal md:w-[290px] md:min-w-[290px]"
      >
        <div className="text-[13px] font-semibold">{medName(m)}</div>
        <div className="text-[12px]">
          {[m.dose, m.route, m.frequency].filter(Boolean).join(" · ") || "Dose not recorded"}
        </div>
        <div className="mt-1">
          <MedStatusBadge order={m} />
        </div>
        {(stopped || alert) && (
          <div className={cn("mt-1 text-[12px]", criticalText)}>
            {!stopped && "No further dose: "}
            {alert ? alertReason(alert) : "The safety alert behind this is not on file."}
            {alert && alert.status !== "Pending Review" && alert.decided_by && (
              <span className="block font-normal text-muted-foreground">
                {alert.status} by {alert.decided_by}
              </span>
            )}
          </div>
        )}
        <div className="mt-1 text-[12px] text-muted-foreground">
          {m.verified_by
            ? `Verified by ${m.verified_by}`
            : count > 0
              ? "Verifying pharmacist not recorded"
              : "Not verified by a pharmacist"}
          {count > 1 && <span className="block">{count} doses recorded</span>}
          {(lastRepeat?.given_by ?? m.administered_by) && (
            <span className="block">Last given by {lastRepeat?.given_by ?? m.administered_by}</span>
          )}
        </div>
      </th>
      {cells.map((doses, i) => (
        <td
          key={grid.slots[i]}
          className={cn(
            "min-w-[72px] space-y-1 border-b border-r border-border p-1 align-top",
            now >= grid.slots[i] && now < grid.slots[i] + grid.colMs && "bg-info-soft",
          )}
        >
          {doses.map((d) => (
            <DoseChip key={d.t} dose={d} first={f.kind === "continuous" ? "Started" : undefined} />
          ))}
        </td>
      ))}
    </tr>
  );
}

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
        <th
          colSpan={COLUMNS + 1}
          scope="rowgroup"
          className="border-b border-border bg-muted/60 px-2 py-1 text-left text-[12px] font-semibold"
        >
          <span className="sticky left-2">{title}</span>
        </th>
      </tr>
      {rows.map((m) => (
        <MarRow key={m.id} m={m} grid={grid} now={now} />
      ))}
    </tbody>
  );
}

/** Doses given and due per order on a clock grid, with the reason beside every order that was held or rejected. */
export function MarSection() {
  const { meds, doses, patient, dischargedAt } = useChart();
  const now = useMinuteClock();
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(0);
  const anchor = dischargedAt ?? now;
  const grid = useMemo(() => marGrid(anchor, zoom, COLUMNS, page), [anchor, zoom, page]);
  const { current, stopped, home } = marSections(meds.rows ?? []);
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
    <>
      <Card
        id="mar"
        title="Medication administration record"
        actions={
          <div className="flex flex-wrap items-center gap-1">
            <label className="mr-1 flex items-center gap-1 text-[12px] text-foreground">
              Column
              <select
                value={zoom}
                onChange={(e) => {
                  setZoom(Number(e.target.value));
                  setPage(0);
                }}
                className="h-8 rounded-md border border-border bg-card px-1.5"
              >
                {ZOOMS.map((z) => (
                  <option key={z} value={z}>
                    {z} h
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={smallButton} onClick={() => setPage(page - 1)}>
              <ChevronLeft className="h-3.5 w-3.5" /> Earlier
            </button>
            <button
              type="button"
              className={smallButton}
              disabled={page === 0}
              onClick={() => setPage(0)}
            >
              {dischargedAt === null ? "Now" : "Discharge"}
            </button>
            <button type="button" className={smallButton} onClick={() => setPage(page + 1)}>
              Later <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        }
      >
        {doses.error && (
          <div className="p-2">
            <InlineError
              message="Repeat doses could not be read. Doses already given may be missing here, and due times are not shown."
              onRetry={doses.reload}
            />
          </div>
        )}
        <DataGate
          data={{ ...meds, rows: meds.rows && [...current, ...stopped] }}
          what="Medication orders"
          empty="No medication has been ordered during this admission."
        >
          {() => (
            <>
              <div
                ref={box}
                className="relative overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label="Administration grid"
              >
                <table className="w-full border-collapse" data-testid="mar-grid">
                  <thead>
                    <tr>
                      <th className={cn(thClass, "sticky left-0 z-[2]")}>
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
                            data-now={isNow || undefined}
                            className={cn(
                              thClass,
                              "py-1 text-center",
                              isNow && "bg-info-soft text-foreground",
                            )}
                          >
                            {clock(s)}
                            <span className="block font-normal">
                              {isNow
                                ? "now"
                                : crossesDay && newDay
                                  ? formatDate(s).slice(0, 6)
                                  : "\u00a0"}
                            </span>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <Group title="Current orders" rows={current} grid={grid} now={now} />
                  <Group
                    id="not-given"
                    title="Not given: rejected or stopped"
                    rows={stopped}
                    grid={grid}
                    now={now}
                  />
                </table>
              </div>
              <p className="px-3 py-2 text-[12px] text-muted-foreground">
                The first dose is due an hour after the order; later due times are calculated from
                the ordered frequency, counted from the last dose recorded.{" "}
                <span className={warningText}>Not charted</span> means a calculated time passed with
                no administration on file, not that the dose was missed. As-needed orders have no
                calculated times.
              </p>
            </>
          )}
        </DataGate>
      </Card>

      <Card id="home-medications" title="Home medications">
        {meds.rows === null || home.length === 0 ? (
          <HistoryList
            raw={null}
            items={(patient.current_medications ?? "")
              .split(/;|\n/)
              .map((s) => s.trim())
              .filter(Boolean)}
            emptyLabel="No home medications documented."
          />
        ) : (
          <>
            <EmptyLine>
              Recorded at admission. These are not inpatient orders and are not given from this
              list.
            </EmptyLine>
            <ul className="divide-y divide-border border-t border-border text-[13px]">
              {home.map((m) => (
                <li
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <span>
                    <span className="font-semibold">{medName(m)}</span>{" "}
                    {[m.dose, m.route, m.frequency].filter(Boolean).join(" · ")}
                  </span>
                  <MedStatusBadge order={m} />
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
    </>
  );
}
