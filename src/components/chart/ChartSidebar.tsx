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
    <h2 className="mb-1 flex items-center gap-1.5 text-[max(0.75rem,11px)] font-semibold text-slate-800">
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
      className="hidden xl:block print:hidden w-[300px] shrink-0 bg-white border-l border-slate-300"
    >
      <div className="px-3 pt-2 pb-3 border-b border-slate-200">
        <h2 className="text-[max(0.8125rem,11px)] font-semibold text-slate-900 leading-tight">
          This visit
        </h2>
        <div className="text-[11px] text-slate-700 mt-1">
          {patient.assigned_department?.trim() || "Department not recorded"}
          <span className="text-slate-500">
            {" · "}
            {patient.room ? `Room ${patient.room}` : "No room"}
          </span>
        </div>
        <div className="mt-2 text-[max(0.8125rem,11px)] font-semibold text-orange-700">
          {presentingComplaint(patient.chief_complaint) || "—"}
        </div>
        <div className="mt-2 flex items-baseline gap-1.5 text-[11px] text-slate-500">
          <div>Acc#</div>
          <div className="font-mono text-slate-700">SE{patient.mrn.slice(-7)}</div>
        </div>
      </div>

      <div className="on-dark px-3 py-2 border-b border-slate-200 bg-[#0b2545] text-white">
        <div className="mb-1.5 flex items-center justify-between text-[10px] uppercase tracking-widest text-white/70">
          {dischargedAt === null ? "Live Telemetry" : "Last telemetry"}
          {dischargedAt === null && (
            <span className="flex items-center gap-1.5 font-semibold text-emerald-300">
              <Activity className="h-3.5 w-3.5 animate-pulse text-emerald-400" aria-hidden />
              Live
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-x-4 gap-y-1.5">
          {TELEMETRY.map((k) => (
            <div key={k} className="flex flex-col leading-tight">
              <span className="text-[10px] uppercase tracking-wider text-white/70">
                {VITAL_INFO[k].label}
              </span>
              <VitalSign reading={latest} vital={k} dark className="text-[1.0625rem] font-bold" />
            </div>
          ))}
        </div>
      </div>

      <Part title="Active Problems">
        <ul className="space-y-0.5 text-[max(0.75rem,11px)] text-slate-700">
          {problems.map((x) => (
            <li key={x.name}>{x.name}</li>
          ))}
        </ul>
      </Part>

      <Part title="Allergies">
        {allergies.items.length === 0 ? (
          <div className={`text-[max(0.75rem,11px)] ${allergyClass}`}>{allergies.text}</div>
        ) : (
          <ul className="text-[max(0.75rem,11px)] text-slate-700">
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
        <div className="mt-0.5 grid grid-cols-[52px_1fr] gap-y-1 text-[max(0.75rem,11px)]">
          <span className="text-slate-600">Code</span>
          <span className={code.alert ? criticalText : code.state === "missing" ? warningText : ""}>
            {code.text}
          </span>
          <span className="text-slate-600">Allergy</span>
          <span className={allergyClass}>{allergies.text}</span>
        </div>
      </Part>
    </aside>
  );
}
