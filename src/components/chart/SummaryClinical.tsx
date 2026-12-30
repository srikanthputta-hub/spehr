import { useMemo } from "react";
import { FlagText, refText, ResultValue } from "@/components/chart/badges";
import { useChart, useChartVitals, useMinuteClock } from "@/components/chart/chart-context";
import { DataGate, EmptyLine } from "@/components/chart/DataGate";
import {
  alertFor,
  alertReason,
  doseSummary,
  marSections,
  medName,
  orderState,
} from "@/components/chart/logic/mar";
import { buildAnalytes, isCriticalFlag, newAndCritical } from "@/components/chart/logic/results";
import { isCriticalImaging } from "@/components/chart/logic/timeline";
import {
  direction,
  FLOWSHEET_VITALS,
  vitalPoints,
  vitalRanges,
  vitalsSeries,
} from "@/components/chart/logic/trend";
import { OpenLink } from "@/components/chart/OpenLink";
import { ProblemList } from "@/components/chart/ProblemList";
import { Sparkline } from "@/components/chart/Sparkline";
import { criticalText, tdClass, thClass, warningText } from "@/components/chart/styles";
import { Card } from "@/components/chart/WidgetHeader";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { VITAL_INFO, vitalFlag } from "@/lib/vitals";
import { cn } from "@/lib/utils";

const RESULTS_SHOWN = 10;
const TREND_HOURS = 12;

export function ProblemsCard() {
  return (
    <Card title="Problems" actions={<OpenLink to="problems" label="History" />}>
      <ProblemList />
    </Card>
  );
}

/** What the patient is on, with the last dose and the next. */
export function ActiveMedsCard() {
  const { meds, alerts, doses, dischargedAt } = useChart();
  const now = useMinuteClock();
  const context = {
    repeats: doses.error ? null : doses.rows,
    alerts: alerts.rows ?? [],
    stop: dischargedAt,
  };
  return (
    <Card title="Medications" actions={<OpenLink to="mar" label="Administration record" />}>
      <DataGate data={meds} what="Medications" empty="No medication orders for this patient.">
        {(rows) => {
          const { current, stopped, home } = marSections(rows);
          return (
            <>
              {current.length === 0 && <EmptyLine>No active inpatient medication.</EmptyLine>}
              <ul className="divide-y divide-line text-sm" data-testid="active-meds">
                {current.map((m) => {
                  const held = orderState(m) === "held";
                  const alert = held ? alertFor(m, alerts.rows ?? []) : null;
                  return (
                    <li key={m.id} className="px-2 py-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <span className="min-w-0">
                          <span className="font-semibold">{medName(m)}</span>{" "}
                          {[m.dose, m.route, m.frequency].filter(Boolean).join(" ")}
                        </span>
                        <span className={cn("text-xs", held ? criticalText : "text-ink-2")}>
                          {doseSummary(m, now, context)}
                        </span>
                      </div>
                      {alert && <p className={cn("text-xs", criticalText)}>{alertReason(alert)}</p>}
                    </li>
                  );
                })}
              </ul>
              {home.length > 0 && (
                <p className="border-t border-line px-2 py-1 text-xs">
                  <span className="text-ink-3">Before admission: </span>
                  {home.map((m) => [medName(m), m.dose].filter(Boolean).join(" ")).join(", ")}
                </p>
              )}
              {stopped.length > 0 && (
                <p className="border-t border-line px-2 py-1 text-xs">
                  <span className={warningText}>Rejected or stopped:</span>{" "}
                  {stopped.map(medName).join(", ")}. <OpenLink to="not-given" label="See why" />
                </p>
              )}
            </>
          );
        }}
      </DataGate>
    </Card>
  );
}

/** Where each vital sign is heading; the latest reading itself stands beside the chart. */
export function VitalTrendsCard() {
  const { patient } = useChart();
  const { now, latest } = useChartVitals();
  const series = useMemo(
    () => vitalsSeries(patient, now, TREND_HOURS, latest),
    [patient, now, latest],
  );
  return (
    <Card
      title={`Vital signs, last ${TREND_HOURS} h`}
      actions={<OpenLink to="vitals" label="Flowsheet" />}
    >
      {series.length === 0 ? (
        <EmptyLine>No reading yet.</EmptyLine>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full" data-testid="vital-trends">
            <thead>
              <tr>
                <th className={thClass}>Vital sign</th>
                <th className={thClass}>Trend</th>
                <th className={thClass}>Low to high</th>
                <th className={cn(thClass, "text-right")}>Reference</th>
              </tr>
            </thead>
            <tbody>
              {FLOWSHEET_VITALS.map((k) => {
                const points = vitalPoints(series, k);
                const values = points.map((p) => p.value);
                const second = points.map((p) => p.second).filter((v) => v !== undefined);
                const flags = series.map((r) => vitalFlag(r, k) ?? "normal");
                const outside = [
                  flags.some((f) => f.endsWith("low")) && "L",
                  flags.some((f) => f.endsWith("high")) && "H",
                ].filter(Boolean);
                const critical = flags.some((f) => f.startsWith("critical"));
                return (
                  <tr key={k}>
                    <th scope="row" className={cn(tdClass, "text-left font-semibold")}>
                      {VITAL_INFO[k].label}
                    </th>
                    <td className={tdClass}>
                      <Sparkline
                        data={points}
                        range={vitalRanges(k)[0]}
                        label={`${VITAL_INFO[k].label}${k === "bp" ? " systolic" : ""}: ${direction(values) ?? "one reading"} over the last ${TREND_HOURS} hours or since admission`}
                      />
                    </td>
                    <td
                      className={cn(
                        tdClass,
                        "whitespace-nowrap tabular-nums",
                        outside.length > 0 && "font-bold text-warning",
                        critical && "text-critical",
                      )}
                    >
                      {span(values)}
                      {second.length > 0 && ` / ${span(second)}`}
                      {outside.length > 0 && (
                        <span className="text-xs">
                          {` ${outside.join(", ")}${critical ? " critical" : ""}`}
                        </span>
                      )}
                    </td>
                    <td className={cn(tdClass, "whitespace-nowrap text-right text-xs text-ink-3")}>
                      {VITAL_INFO[k].range}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
const span = (v: number[]) => {
  const [lo, hi] = [Math.min(...v), Math.max(...v)];
  return lo === hi ? `${lo}` : `${lo}–${hi}`;
};

/** Critical results first, then the newest. */
export function ResultsCard() {
  const now = useMinuteClock();
  const { labs, results, imaging, patient } = useChart();
  const analytes = useMemo(
    () => newAndCritical(buildAnalytes(results ?? [], patient.gender)),
    [results, patient.gender],
  );
  const critical = analytes.filter((a) => isCriticalFlag(a.latest.flag)).length;
  // Critical results are never cut off by the length of the list.
  const shown = analytes.slice(0, Math.max(RESULTS_SHOWN, critical));
  const urgentImaging = (imaging.rows ?? []).filter(isCriticalImaging);
  return (
    <Card title="New and critical results" actions={<OpenLink to="results" label="All results" />}>
      {imaging.error && (
        <p className={cn("px-2 pt-1 text-xs", warningText)}>Imaging could not be read.</p>
      )}
      {urgentImaging.map((i) => (
        <div key={i.id} className="border-b border-line bg-critical-soft px-2 py-1 text-sm">
          <span className="font-semibold">{i.exam_type}</span> <FlagText flag="critical" />
          <span className="block text-xs">{i.impression}</span>
        </div>
      ))}
      <DataGate
        data={{ ...labs, rows: results }}
        what="Results"
        empty="No laboratory result has been released yet."
      >
        {() => (
          <ul className="divide-y divide-line text-sm" data-testid="new-results">
            {shown.map((a) => (
              <li
                key={a.key}
                className={cn(
                  "grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_4.5rem_auto] items-baseline gap-x-2 px-2 py-1",
                  isCriticalFlag(a.latest.flag) && "bg-critical-soft",
                )}
              >
                <span>{a.name}</span>
                <ResultValue result={a.latest} />
                <span className="text-xs text-ink-3" title={refText(a.latest)}>
                  {a.latest.ref ?? ""}
                </span>
                <span
                  className="text-right text-xs tabular-nums text-ink-2"
                  title={formatDateTime(a.latest.at)}
                >
                  {formatCellTime(a.latest.at, now)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </DataGate>
      {analytes.length > shown.length && (
        <p className="border-t border-line px-2 py-1 text-xs text-ink-3">
          {analytes.length - shown.length} more on the Results tab
        </p>
      )}
    </Card>
  );
}
