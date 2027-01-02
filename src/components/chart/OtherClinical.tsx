import { careProfileFor } from "@/lib/clinical-scenarios";
import { useChart } from "@/components/chart/chart-context";
import { LabStatusBadge, RadStatusBadge } from "@/components/chart/badges";
import { DataGate } from "@/components/chart/DataGate";
import { Card, SuggestedNote } from "@/components/chart/WidgetHeader";

const MICRO = /culture|urinalysis|urine wbc|gram stain|\bpcr\b|influenza|covid|difficile/i;

/** Cultures, urinalysis and similar tests actually ordered for the patient, in any status. */
function MicrobiologyList() {
  const { labs } = useChart();
  return (
    <DataGate
      data={{ ...labs, rows: labs.rows?.filter((r) => MICRO.test(r.test_type ?? "")) ?? null }}
      what="Microbiology"
      empty="No microbiology ordered."
    >
      {(rows) => (
        <ul className="divide-y divide-slate-200 text-[max(0.75rem,11px)]">
          {rows.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <span>{m.test_type}</span>
              <LabStatusBadge status={m.status ?? "Ordered"} />
            </li>
          ))}
        </ul>
      )}
    </DataGate>
  );
}

/** No diet or activity order is stored; what the care plan suggests is shown as that. */
function DietActivity() {
  const care = careProfileFor(useChart().patient);
  return (
    <>
      <p className="px-3 pt-2 text-[max(0.75rem,11px)] text-muted-foreground">
        Not charted: no order on file.
      </p>
      <SuggestedNote />
      <dl className="grid grid-cols-[110px_1fr] gap-y-1 px-3 py-2 text-[max(0.75rem,11px)]">
        <dt className="text-muted-foreground">Diet</dt>
        <dd data-testid="diet">{care.diet}</dd>
        <dt className="text-muted-foreground">Activity</dt>
        <dd>{care.activity}</dd>
        <dt className="text-muted-foreground">Precautions</dt>
        <dd>{care.precautions}</dd>
      </dl>
    </>
  );
}

function ImagingList() {
  const { imaging } = useChart();
  return (
    <DataGate data={imaging} what="Imaging" empty="No imaging ordered.">
      {(rows) => (
        <ul className="divide-y divide-slate-200 text-[max(0.75rem,11px)]">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <span>{r.exam_type ?? "Imaging"}</span>
              <RadStatusBadge status={r.status} />
            </li>
          ))}
        </ul>
      )}
    </DataGate>
  );
}

export function OtherClinicalView() {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <Card title="Imaging">
        <ImagingList />
      </Card>
      <Card title="Microbiology">
        <MicrobiologyList />
      </Card>
      <Card title="Diet / Activity Orders" className="md:col-span-2">
        <DietActivity />
      </Card>
    </div>
  );
}
