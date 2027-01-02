import { useMemo } from "react";
import { TrendingUp } from "lucide-react";
import { VitalSign } from "@/components/patient/VitalSign";
import { useChart, useChartVitals } from "@/components/chart/chart-context";
import { EmptyLine } from "@/components/chart/DataGate";
import { FLOWSHEET_VITALS, vitalsSeries } from "@/components/chart/logic/trend";
import { tdClass, thClass } from "@/components/chart/styles";
import { Card } from "@/components/chart/WidgetHeader";
import { formatDateTime } from "@/lib/format";
import { fToC, VITAL_INFO } from "@/lib/vitals";

const HOURS = 3;

/** Vital signs by the hour. The last column is the latest reading, the same one every other view shows. */
export function FlowsheetsView() {
  const { patient, dischargedAt } = useChart();
  const { now, latest } = useChartVitals();
  const cols = useMemo(() => vitalsSeries(patient, now, HOURS, latest), [patient, now, latest]);
  return (
    <Card title="Vital Signs Flowsheet" icon={<TrendingUp className="h-3.5 w-3.5" />}>
      <div className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600">
        By the hour, last {HOURS} hours{dischargedAt === null ? "" : " before discharge"}. Admitted{" "}
        {formatDateTime(patient.admission_time)}. H = above range, L = below range.
      </div>
      {cols.length === 0 ? (
        <EmptyLine>No reading yet.</EmptyLine>
      ) : (
        <div className="overflow-x-auto print:overflow-visible">
          <table
            className="w-full min-w-[640px] md:min-w-[860px] print:min-w-0 text-[max(0.75rem,11px)]"
            data-testid="flowsheet"
          >
            <thead>
              <tr>
                <th className={`${thClass} md:w-[14%]`}>Parameter</th>
                <th className={`${thClass} md:w-[14%]`}>Reference</th>
                {cols.map((c, i) => (
                  <th
                    key={c.at}
                    className={`${thClass} whitespace-normal tabular-nums md:w-[18%] md:whitespace-nowrap print:whitespace-normal`}
                  >
                    {formatDateTime(c.at)}
                    {i === cols.length - 1 ? (dischargedAt === null ? " · now" : " · last") : ""}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {FLOWSHEET_VITALS.map((k) => (
                <tr key={k} className="hover:bg-slate-50">
                  <th
                    scope="row"
                    className={tdClass + " whitespace-nowrap text-left font-semibold"}
                  >
                    {VITAL_INFO[k].label} ({VITAL_INFO[k].unit})
                  </th>
                  <td className={tdClass + " font-mono text-slate-500 md:whitespace-nowrap"}>
                    {VITAL_INFO[k].range}
                  </td>
                  {cols.map((c) => (
                    <td key={c.at} className={tdClass}>
                      <VitalSign reading={c} vital={k} unit={false} />
                      {k === "temp" && (
                        <div className="text-[11px] text-slate-500">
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
      )}
    </Card>
  );
}
