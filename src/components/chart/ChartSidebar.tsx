import type { ReactNode } from "react";
import { Activity } from "lucide-react";
import { VitalSign } from "@/components/patient/VitalSign";
import { useAllergyStatus } from "@/hooks/useAllergyStatus";
import { useChart, useChartVitals } from "@/components/chart/chart-context";
import { CurrentVitals } from "@/components/chart/CurrentVitals";
import { criticalText, warningText } from "@/components/chart/styles";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { codeStatus } from "@/lib/code-status";
import { VITAL_INFO, type VitalKey } from "@/lib/vitals";

const TELEMETRY: VitalKey[] = ["hr", "bp", "spo2"];

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="px-3 py-2 border-b border-slate-200 last:border-0">
    <h2 className="mb-1 flex items-center gap-1.5 text-[12px] font-semibold text-slate-800">
      <span className="h-2 w-2 rounded-full bg-slate-800" aria-hidden /> {title}
    </h2>
    {children}
  </div>
);

/** The patient at a glance, beside every tab on a wide screen. */
export function ChartSidebar() {
  const { patient, problems, dischargedAt } = useChart();
  const { latest } = useChartVitals();
  const allergies = useAllergyStatus(patient);
  const code = codeStatus(patient.code_status);
  const allergyClass =
    allergies.state === "recorded"
      ? criticalText
      : allergies.state === "unknown"
        ? warningText
        : "text-slate-700";
  return (
    <aside
      aria-label="This visit"
      className="hidden xl:block print:hidden w-[300px] shrink-0 bg-white border-l border-slate-300 min-h-[calc(100vh-50px)]"
    >
      <div className="px-3 pt-2 pb-3 border-b border-slate-200">
        <h2 className="text-[13px] font-semibold text-slate-900 leading-tight">This visit</h2>
        <div className="text-[11px] text-slate-700 mt-1">
          {patient.assigned_department?.trim() || "Department not recorded"}{" "}
          <span className="text-slate-500">
            {patient.room ? `Room ${patient.room}` : "No room"}
          </span>
        </div>
        <div className="mt-2 text-[13px] font-semibold text-orange-700">
          {presentingComplaint(patient.chief_complaint) || "—"}
        </div>
        <div className="mt-2 text-[10px] text-slate-500">
          <div>Acc#</div>
          <div className="font-mono text-slate-700">SE{patient.mrn.slice(-7)}</div>
        </div>
      </div>

      <div className="on-dark px-3 py-2 border-b border-slate-200 bg-[#0b2545] text-white">
        <div className="text-[10px] uppercase tracking-widest text-white/70 mb-1">
          {dischargedAt === null ? "Live Telemetry" : "Last telemetry"}
        </div>
        <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
          {TELEMETRY.map((k) => (
            <div key={k} className="flex flex-col leading-tight">
              <span className="text-[9px] uppercase tracking-widest text-white/70">
                {VITAL_INFO[k].label}
              </span>
              <VitalSign reading={latest} vital={k} dark className="text-[17px] font-bold" />
            </div>
          ))}
          {dischargedAt === null && (
            <div className="flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-emerald-400 animate-pulse" aria-hidden />
              <span className="text-[10px] uppercase tracking-wider text-emerald-300 font-semibold">
                Live
              </span>
            </div>
          )}
        </div>
      </div>

      <Part title="Active Problems">
        <ul className="text-[12px] text-slate-700">
          {problems.map((x) => (
            <li key={x.name}>{x.name}</li>
          ))}
        </ul>
      </Part>

      <Part title="Allergies">
        {allergies.items.length === 0 ? (
          <div className={`text-[11.5px] ${allergyClass}`}>{allergies.text}</div>
        ) : (
          <ul className="text-[11.5px] text-slate-700">
            {allergies.items.map((a) => (
              <li key={a.name} className="flex justify-between gap-2">
                <span className="font-semibold text-critical">{a.name}</span>
                <span className="text-slate-500">{a.reaction ?? a.type}</span>
              </li>
            ))}
          </ul>
        )}
      </Part>

      <Part title="Vitals: Current">
        <CurrentVitals />
        <div className="mt-1 grid grid-cols-[60px_1fr] gap-y-1 text-[11.5px]">
          <span className="text-slate-600">Code</span>
          <span
            className={
              code.alert ? criticalText : code.state === "missing" ? warningText : "font-mono"
            }
          >
            {code.text}
          </span>
          <span className="text-slate-600">Allergy</span>
          <span className={allergyClass}>{allergies.text}</span>
        </div>
      </Part>
    </aside>
  );
}
