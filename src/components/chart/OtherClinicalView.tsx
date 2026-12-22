import { careProfileFor } from "@/lib/clinical-scenarios";
import { WidgetHeader } from "@/components/chart/WidgetHeader";
import { useMicrobiology, useRadiology } from "@/components/chart/chart-data";
import { widgetBox } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

export function OtherClinicalView({ patient }: { patient: PatientRecord }) {
  const imaging = useRadiology(patient.mrn);
  const care = careProfileFor(patient);
  const micro = useMicrobiology(patient.mrn);
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <section className={widgetBox}>
        <WidgetHeader title="Imaging" />
        <ul className="divide-y divide-slate-200 text-[12px]">
          {imaging === null ? (
            <li className="px-3 py-2 text-slate-500">Loading…</li>
          ) : imaging.length === 0 ? (
            <li className="px-3 py-2 text-slate-500">No imaging ordered</li>
          ) : (
            imaging.slice(0, 6).map((r) => {
              const reported = !!r.resulted_at;
              return (
                <li key={r.id} className="px-3 py-2 flex justify-between">
                  <span>{r.exam_type}</span>
                  <span
                    className={
                      reported ? "text-emerald-700 font-semibold" : "text-amber-700 font-semibold"
                    }
                  >
                    {reported ? "Resulted" : "In Progress"}
                  </span>
                </li>
              );
            })
          )}
        </ul>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Microbiology" />
        <ul className="divide-y divide-slate-200 text-[12px]">
          {micro === null ? (
            <li className="px-3 py-2 text-slate-500">Loading…</li>
          ) : micro.length === 0 ? (
            <li className="px-3 py-2 text-slate-500">No microbiology ordered</li>
          ) : (
            micro.map((m) => (
              <li key={m.id} className="px-3 py-2 flex justify-between">
                <span>{m.test_type}</span>
                <span className="text-slate-600">{m.status ?? "Ordered"}</span>
              </li>
            ))
          )}
        </ul>
      </section>
      <section className={widgetBox + " md:col-span-2"}>
        <WidgetHeader title="Diet / Activity Orders" />
        <dl className="grid grid-cols-[160px_1fr] gap-y-1 px-3 py-2 text-[12px]">
          <dt className="text-slate-600">Diet</dt>
          <dd data-testid="diet">{care.diet}</dd>
          <dt className="text-slate-600">Activity</dt>
          <dd>{care.activity}</dd>
          <dt className="text-slate-600">Precautions</dt>
          <dd>{care.precautions}</dd>
        </dl>
      </section>
    </div>
  );
}
