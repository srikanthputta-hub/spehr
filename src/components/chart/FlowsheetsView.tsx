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
      <div className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-[10.5px] text-slate-600">
        By the hour, last {HOURS} hours{dischargedAt === null ? "" : " before discharge"}. Admitted{" "}
        {formatDateTime(patient.admission_time)}. H = above range, L = below range.
      </div>
      {cols.length === 0 ? (
        <EmptyLine>No reading yet.</EmptyLine>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-[12px]" data-testid="flowsheet">
            <thead>
              <tr>
                <th className={thClass}>Parameter</th>
                <th className={thClass}>Reference</th>
                {cols.map((c, i) => (
                  <th key={c.at} className={thClass + " text-center"}>
                    {formatDateTime(c.at)}
                    {i === cols.length - 1 ? (dischargedAt === null ? " · now" : " · last") : ""}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {FLOWSHEET_VITALS.map((k) => (
                <tr key={k} className="hover:bg-slate-50">
                  <th scope="row" className={tdClass + " text-left font-semibold"}>
                    {VITAL_INFO[k].label} ({VITAL_INFO[k].unit})
                  </th>
                  <td className={tdClass + " font-mono text-slate-500"}>{VITAL_INFO[k].range}</td>
                  {cols.map((c) => (
                    <td key={c.at} className={tdClass + " text-center"}>
                      <VitalSign reading={c} vital={k} unit={false} />
                      {k === "temp" && (
                        <div className="text-[10px] text-slate-500">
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
