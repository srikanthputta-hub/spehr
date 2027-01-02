import { VitalSign } from "@/components/patient/VitalSign";
import { useChart, useChartVitals } from "@/components/chart/chart-context";
import { FLOWSHEET_VITALS } from "@/components/chart/logic/trend";
import { formatDateTime } from "@/lib/format";
import { VITAL_INFO } from "@/lib/vitals";

/** The latest vital signs with their time, units, flags and reference ranges. */
export function CurrentVitals() {
  const { dischargedAt } = useChart();
  const { latest } = useChartVitals();
  return (
    <div data-testid="vitals-current">
      <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
        {latest
          ? `${dischargedAt === null ? "" : "Last before discharge "}${formatDateTime(latest.at)}`
          : "No reading yet"}
      </div>
      <table className="w-full text-[max(0.75rem,11px)]">
        <tbody>
          {FLOWSHEET_VITALS.map((k) => (
            <tr key={k}>
              <th scope="row" className="w-[52px] py-0.5 pr-2 text-left font-normal text-slate-600">
                {VITAL_INFO[k].label}
              </th>
              <td className="py-0.5 pr-2 whitespace-nowrap">
                <VitalSign reading={latest} vital={k} />
              </td>
              <td className="py-0.5 text-right text-[10px] text-slate-500 whitespace-nowrap">
                {VITAL_INFO[k].range}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
