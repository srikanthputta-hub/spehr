import { Check } from "lucide-react";
import { useChart } from "@/components/chart/chart-context";
import {
  alertFor,
  alertReason,
  blockingAlert,
  dosesFor,
  doseSummary,
  givenBy,
  givenTimes,
  initials,
  medName,
  orderState,
  parseFrequency,
  slotDoses,
  type Dose,
  type DoseState,
  type MarGrid,
} from "@/components/chart/logic/mar";
import { criticalText } from "@/components/chart/styles";
import type { MedOrderRow } from "@/components/chart/types";
import { formatDateTime, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** What a dose reads in the grid. A dose given on time is quiet; what waits or was missed stands out. */
export const DOSE: Record<DoseState, { label: string; className: string }> = {
  given: { label: "Given", className: "border-transparent text-ink" },
  due: { label: "Due", className: "border-info bg-surface text-ink" },
  "not-charted": {
    label: "Not charted",
    className: "border-warning-line bg-warning-soft text-ink",
  },
  // The time it falls due; it cannot be given before a pharmacist has verified it.
  unverified: {
    label: "Not verified",
    className: "border-dashed border-line-strong bg-surface-2 text-ink",
  },
  awaiting: {
    label: "Ordered",
    className: "border-dashed border-line-strong bg-surface-2 text-ink",
  },
  held: { label: "Held", className: cn("border-critical-line bg-critical-soft", criticalText) },
  rejected: {
    label: "Rejected",
    className: cn("border-critical-line bg-critical-soft", criticalText),
  },
  stopped: { label: "Stopped", className: "border-line bg-surface-3 text-ink-2" },
};

export const clock = (t: number) => formatTime(t).replace(" UTC", "");

function DoseMark({ dose, label, by }: { dose: Dose; label: string; by: string | null }) {
  return (
    <span
      data-dose={dose.state}
      title={[`${label} ${formatDateTime(dose.t)}`, by && `by ${by}`].filter(Boolean).join(" ")}
      className={cn(
        "block rounded-sm border px-1 text-left text-2xs leading-[1.35]",
        DOSE[dose.state].className,
      )}
    >
      <span className="flex items-center gap-0.5 font-semibold">
        {dose.state === "given" && <Check className="h-3 w-3 shrink-0 text-success" aria-hidden />}
        {label}
      </span>
      <span className="tabular-nums">
        {clock(dose.t)}
        {by && <span className="text-ink-2"> {initials(by)}</span>}
      </span>
    </span>
  );
}

/** One order: the drug and how it stands on the left, its doses under the hours. */
export function MarRow({ m, grid, now }: { m: MedOrderRow; grid: MarGrid; now: number }) {
  const { alerts, doses, dischargedAt } = useChart();
  const repeats = doses.error ? null : doses.rows;
  const state = orderState(m);
  const context = { repeats, alerts: alerts.rows ?? [], stop: dischargedAt };
  const cells = slotDoses(dosesFor(m, now, grid.end, context), grid);
  const stopped = state === "held" || state === "rejected";
  const alert = stopped
    ? alertFor(m, alerts.rows ?? [])
    : state === "active" || state === "awaiting"
      ? blockingAlert(m, alerts.rows ?? [])
      : null;
  const continuous = parseFrequency(m.frequency).kind === "continuous";
  const given = givenTimes(m, repeats).length;
  return (
    <tr data-testid="mar-row" data-state={state}>
      <th
        scope="row"
        className="sticky left-0 z-[1] h-10 w-[150px] min-w-[150px] border-b border-r border-line border-r-line-strong bg-surface px-2 py-1 text-left align-top text-sm font-normal text-ink md:w-[290px] md:min-w-[290px]"
      >
        <span className="font-semibold">{medName(m)}</span>{" "}
        {[m.dose, m.route, m.frequency].filter(Boolean).join(" ") || "Dose not recorded"}
        <span className="block text-xs text-ink-2">
          {doseSummary(m, now, context)}
          {given > 1 && ` · ${given} doses recorded`}
        </span>
        {(stopped || alert) && (
          <span className={cn("block text-xs", criticalText)}>
            {!stopped && "No further dose: "}
            {alert ? alertReason(alert) : "The safety alert behind this is not on file."}
            {alert && alert.status !== "Pending Review" && alert.decided_by && (
              <span className="block font-normal text-ink-2">
                {alert.status} by {alert.decided_by}
              </span>
            )}
          </span>
        )}
      </th>
      {cells.map((slot, i) => {
        const start = grid.slots[i];
        const isNow = now >= start && now < start + grid.colMs;
        return (
          <td
            key={start}
            className={cn(
              "relative min-w-[74px] border-b border-r border-line p-0.5 align-top",
              isNow && "bg-info-soft",
            )}
          >
            {isNow && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-teal"
                style={{ left: `${((now - start) / grid.colMs) * 100}%` }}
              />
            )}
            <span className="relative block space-y-0.5">
              {slot.map((d) => (
                <DoseMark
                  key={d.t}
                  dose={d}
                  label={d.state === "given" && continuous ? "Started" : DOSE[d.state].label}
                  by={d.state === "given" ? givenBy(m, doses.rows, d.t) : null}
                />
              ))}
            </span>
          </td>
        );
      })}
    </tr>
  );
}
