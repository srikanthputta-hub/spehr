import { careProfileFor } from "@/lib/clinical-scenarios";
import { useChart } from "@/components/chart/chart-context";
import { DataGate } from "@/components/chart/DataGate";
import { SuggestedNote } from "@/components/chart/WidgetHeader";

const MICRO = /culture|urinalysis|urine wbc|gram stain|\bpcr\b|influenza|covid|difficile/i;

/** Cultures, urinalysis and similar tests actually ordered for the patient, in any status. */
export function MicrobiologyList() {
  const { labs } = useChart();
  return (
    <DataGate
      data={{ ...labs, rows: labs.rows?.filter((r) => MICRO.test(r.test_type ?? "")) ?? null }}
      what="Microbiology"
      empty="No microbiology ordered."
    >
      {(rows) => (
        <ul className="divide-y divide-border text-[13px]">
          {rows.map((m) => (
            <li key={m.id} className="flex justify-between gap-2 px-3 py-2">
              <span>{m.test_type}</span>
              <span className="text-muted-foreground">{m.status ?? "Ordered"}</span>
            </li>
          ))}
        </ul>
      )}
    </DataGate>
  );
}

/** No diet or activity order is stored; what the care plan suggests is shown as that. */
export function DietActivity() {
  const care = careProfileFor(useChart().patient);
  return (
    <>
      <p className="px-3 pt-2 text-[13px] text-muted-foreground">Not charted: no order on file.</p>
      <SuggestedNote />
      <dl className="grid grid-cols-[110px_1fr] gap-y-1 px-3 pb-2 pt-1 text-[13px]">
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
