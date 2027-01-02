import { careProfileFor } from "@/lib/clinical-scenarios";
import { SuggestedNote, WidgetHeader } from "@/components/chart/WidgetHeader";
import { widgetBox } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

/** The chart stores no nursing assessment, intake and output or referral, so it says so instead of showing values. */
function NotCharted({ title }: { title: string }) {
  return (
    <section className={widgetBox}>
      <WidgetHeader title={title} />
      <p className="px-3 py-2 text-[max(0.75rem,11px)] text-muted-foreground">Not charted</p>
    </section>
  );
}

export function NurseView({ patient }: { patient: PatientRecord }) {
  const care = careProfileFor(patient);
  const consults = care.consults ?? [];
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <NotCharted title="Nursing Assessment" />
      <NotCharted title="Intake &amp; Output (8 hr)" />
      <section className={widgetBox + " md:col-span-2"}>
        <WidgetHeader title="Nursing Priorities: suggested" />
        <SuggestedNote />
        <ul
          className="divide-y divide-slate-200 text-[max(0.75rem,11px)]"
          data-testid="nursing-priorities"
        >
          {care.nursing.map((n) => (
            <li key={n} className="px-3 py-2">
              {n}
            </li>
          ))}
        </ul>
      </section>
      <section className={widgetBox + " md:col-span-2"}>
        <WidgetHeader title="Allied Health Consults" />
        <p className="px-3 py-2 text-[max(0.75rem,11px)] text-muted-foreground">Not charted</p>
        {consults.length > 0 && (
          <p className="border-t border-border px-3 py-2 text-[max(0.75rem,11px)]">
            Suggested by the care plan for this diagnosis, not ordered: {consults.join(", ")}
          </p>
        )}
      </section>
    </div>
  );
}
