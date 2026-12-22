import { TrendingUp } from "lucide-react";
import { VitalSign } from "@/components/patient/VitalSign";
import { currentVitals, useVitalsClock } from "@/hooks/useVitals";
import { formatDateTime } from "@/lib/format";
import { VITAL_INFO, fToC, vitalsTrend } from "@/lib/vitals";
import { FLOWSHEET_VITALS } from "@/components/chart/CurrentVitals";
import { WidgetHeader } from "@/components/chart/WidgetHeader";
import { tdClass, thClass, widgetBox } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

/** Hourly vital signs since admission. The last column is the current reading, the same one every other view shows. */
export function FlowsheetsView({ patient }: { patient: PatientRecord }) {
  const now = useVitalsClock();
  const latest = currentVitals(patient, now);
  const cols = latest ? [...vitalsTrend(patient, now).slice(0, -1), latest] : [];

  return (
    <div className={widgetBox + " overflow-x-auto"}>
      <WidgetHeader title="Vital Signs Flowsheet" icon={<TrendingUp className="h-3.5 w-3.5" />} />
      <div className="px-3 py-1.5 border-b border-slate-200 bg-slate-50 text-[10.5px] text-slate-600">
        Hourly since admission ({formatDateTime(patient.admission_time)}). H = above range, L =
        below range.
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[12px]" data-testid="flowsheet">
          <thead>
            <tr>
              <th className={thClass}>Parameter</th>
              <th className={thClass}>Reference</th>
              {cols.map((c, i) => (
                <th key={i} className={thClass + " text-center"}>
                  {formatDateTime(c.at)}
                  {i === cols.length - 1 ? " · now" : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {FLOWSHEET_VITALS.map((k) => (
              <tr key={k} className="hover:bg-slate-50">
                <td className={tdClass + " font-semibold"}>
                  {VITAL_INFO[k].label} ({VITAL_INFO[k].unit})
                </td>
                <td className={tdClass + " font-mono text-slate-500"}>{VITAL_INFO[k].range}</td>
                {cols.map((c, i) => (
                  <td key={i} className={tdClass + " text-center"}>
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
    </div>
  );
}
