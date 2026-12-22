import { Activity } from "lucide-react";
import { VitalSign } from "@/components/patient/VitalSign";
import { useCurrentVitals } from "@/hooks/useVitals";
import { formatDateTime } from "@/lib/format";
import { VITAL_INFO, type VitalKey } from "@/lib/vitals";
import type { PatientRecord } from "@/components/chart/types";

export const FLOWSHEET_VITALS: VitalKey[] = ["bp", "hr", "rr", "spo2", "temp"];

export function LiveTelemetry({ patient }: { patient: PatientRecord }) {
  const reading = useCurrentVitals(patient);
  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
      {(["hr", "bp", "spo2"] as VitalKey[]).map((k) => (
        <div key={k} className="flex flex-col leading-tight">
          <span className="text-[9px] uppercase tracking-widest text-white/60">
            {VITAL_INFO[k].label}
          </span>
          <VitalSign reading={reading} vital={k} dark className="text-[17px] font-bold" />
        </div>
      ))}
      <div className="flex items-center gap-1.5">
        <Activity className="h-3.5 w-3.5 text-emerald-400 animate-pulse" />
        <span className="text-[10px] uppercase tracking-wider text-emerald-300 font-semibold">
          Live
        </span>
      </div>
    </div>
  );
}

/** The current vital signs with their time, units, flags and reference ranges. */
export function CurrentVitals({ patient }: { patient: PatientRecord }) {
  const reading = useCurrentVitals(patient);
  return (
    <div data-testid="vitals-current">
      <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
        {reading ? formatDateTime(reading.at) : "Loading vital signs…"}
      </div>
      <table className="w-full text-[11.5px]">
        <tbody>
          {FLOWSHEET_VITALS.map((k) => (
            <tr key={k}>
              <td className="py-0.5 pr-2 text-slate-600">{VITAL_INFO[k].label}</td>
              <td className="py-0.5 pr-2 whitespace-nowrap">
                <VitalSign reading={reading} vital={k} />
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
