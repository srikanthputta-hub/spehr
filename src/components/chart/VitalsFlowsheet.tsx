import { useEffect, useMemo, useRef, useState } from "react";
import { VitalSign } from "@/components/patient/VitalSign";
import { formatDate, formatDateTime, formatTime } from "@/lib/format";
import { FLAG_TEXT, fToC, VITAL_INFO } from "@/lib/vitals";
import { useChart, useChartVitals } from "@/components/chart/chart-context";
import { EmptyLine } from "@/components/chart/DataGate";
import {
  FLOWSHEET_VITALS,
  MAX_TREND_HOURS,
  stayHours,
  vitalPoints,
  vitalRanges,
  vitalsSeries,
} from "@/components/chart/logic/trend";
import { tdClass, thClass } from "@/components/chart/styles";
import { TrendChart } from "@/components/chart/TrendChart";
import { Card } from "@/components/chart/WidgetHeader";
import { cn } from "@/lib/utils";

const WINDOWS = [4, 12, 24, MAX_TREND_HOURS];

/** Vital signs by the hour: a chart for each, then the same readings as a table ending on the current one. */
export function VitalsFlowsheet() {
  const { patient, dischargedAt } = useChart();
  const { now, latest } = useChartVitals();
  const [hours, setHours] = useState(12);
  const series = useMemo(
    () => vitalsSeries(patient, now, hours, latest),
    [patient, now, hours, latest],
  );
  const table = useRef<HTMLDivElement>(null);
  const columns = series.length;
  useEffect(() => {
    // Newest readings are on the right; start there.
    if (table.current) table.current.scrollLeft = table.current.scrollWidth;
  }, [columns]);
  const stay = stayHours(patient.admission_time, now);

  return (
    <Card
      id="vitals"
      title="Vital signs flowsheet"
      actions={
        <div role="group" aria-label="Period" className="flex gap-1">
          {WINDOWS.filter((w, i) => i === 0 || stay > WINDOWS[i - 1]).map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={hours === w}
              onClick={() => setHours(w)}
              className={cn(
                "h-7 rounded-md border border-border px-2 text-[12px] font-semibold",
                hours === w
                  ? "bg-primary text-primary-foreground"
                  : "bg-card text-foreground hover:bg-muted",
              )}
            >
              {w === MAX_TREND_HOURS ? "72 h" : `${w} h`}
            </button>
          ))}
        </div>
      }
    >
      <p className="px-3 pt-2 text-[12px] text-muted-foreground">
        Hourly since admission ({formatDateTime(patient.admission_time)})
        {dischargedAt !== null && `, ending at discharge (${formatDateTime(dischargedAt)})`}. Times
        are UTC. Shaded band: reference range. H: above range. L: below range.
      </p>
      {series.length === 0 ? (
        <EmptyLine>No reading yet.</EmptyLine>
      ) : (
        <>
          <div className="grid gap-x-5 gap-y-4 p-3 md:grid-cols-2 xl:grid-cols-3">
            {FLOWSHEET_VITALS.map((k) => (
              <figure key={k} className="min-w-0" data-testid={`vital-chart-${k}`}>
                <figcaption className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-[13px]">
                  <span className="font-semibold">
                    {VITAL_INFO[k].label}{" "}
                    <span className="font-normal text-muted-foreground">
                      ({VITAL_INFO[k].unit}), reference {VITAL_INFO[k].range}
                    </span>
                  </span>
                  <VitalSign reading={latest} vital={k} className="font-semibold" />
                </figcaption>
                <TrendChart
                  points={vitalPoints(series, k).map((p) => ({
                    ...p,
                    flag: p.flag ? FLAG_TEXT[p.flag] : "",
                    ...(p.parts
                      ? {
                          marks: {
                            value: p.parts.value ? FLAG_TEXT[p.parts.value] : "",
                            second: p.parts.second ? FLAG_TEXT[p.parts.second] : "",
                          },
                        }
                      : {}),
                  }))}
                  ranges={vitalRanges(k)}
                  unit={VITAL_INFO[k].unit}
                  names={k === "bp" ? ["Systolic", "Diastolic"] : [VITAL_INFO[k].label]}
                />
              </figure>
            ))}
          </div>
          <div
            ref={table}
            className="overflow-x-auto border-t border-border"
            tabIndex={0}
            role="region"
            aria-label="Vital signs by hour"
          >
            <table className="w-full" data-testid="flowsheet">
              <thead>
                <tr>
                  <th className={cn(thClass, "sticky left-0 z-[1]")}>Vital sign</th>
                  {series.map((c, i) => (
                    <th key={c.at} className={cn(thClass, "py-1 text-center")}>
                      {i === series.length - 1
                        ? dischargedAt === null
                          ? "Now"
                          : "Last"
                        : formatDate(c.at).slice(0, 6)}
                      <br />
                      <span className="font-normal">{formatTime(c.at)}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {FLOWSHEET_VITALS.map((k) => (
                  <tr key={k}>
                    <th
                      scope="row"
                      className={cn(
                        tdClass,
                        "sticky left-0 z-[1] whitespace-nowrap bg-card text-left font-semibold",
                      )}
                    >
                      {VITAL_INFO[k].label}{" "}
                      <span className="font-normal text-muted-foreground">
                        {VITAL_INFO[k].unit}
                      </span>
                      <span className="block whitespace-nowrap text-[11px] font-normal text-muted-foreground">
                        Ref {VITAL_INFO[k].range}
                      </span>
                    </th>
                    {series.map((c) => (
                      <td key={c.at} className={cn(tdClass, "whitespace-nowrap text-center")}>
                        <VitalSign reading={c} vital={k} unit={false} />
                        {k === "temp" && (
                          <div className="text-[11px] text-muted-foreground">
                            {fToC(c.tempF).toFixed(1)} °C
                          </div>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}
