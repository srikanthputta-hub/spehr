import { PreventiveScreeningList } from "@/components/patient/PreventiveScreeningWidget";
import { careProfileFor } from "@/lib/clinical-scenarios";
import { SuggestedNote, WidgetHeader } from "@/components/chart/WidgetHeader";
import { widgetBox } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

export function HealthMgmtView({ patient }: { patient: PatientRecord }) {
  const care = careProfileFor(patient);
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <section className={widgetBox}>
        <WidgetHeader title="Care Plan Goals: suggested" />
        <SuggestedNote />
        <ul className="divide-y divide-slate-200 text-[max(0.75rem,11px)]">
          {care.goals.map((g) => (
            <li key={g} className="px-3 py-2">
              {g}
            </li>
          ))}
        </ul>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Preventive / Screening" />
        <PreventiveScreeningList mrn={patient.mrn} />
      </section>
      <section className={widgetBox + " md:col-span-2"}>
        <WidgetHeader title="Health Maintenance and Teaching: suggested" />
        <SuggestedNote />
        <ul className="divide-y divide-slate-200 text-[max(0.75rem,11px)]">
          {care.healthMaintenance.map((h) => (
            <li key={h} className="px-3 py-2">
              {h}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
