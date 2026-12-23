import { useEffect } from "react";
import { usePatientConditionFlags } from "@/lib/condition-flags";
import { runConditionRules } from "@/lib/safety-alerts-engine";
import { processCdsForMrn } from "@/hooks/useCdsSuggestionsWatcher";

/** Chronic-condition chips for the chart, driven by the published value sets. Renders nothing when there are none. */
export function ConditionFlagChips({ mrn }: { mrn: string }) {
  const flags = usePatientConditionFlags(mrn);
  // Opening a chart also evaluates the patient's current conditions (high acuity, sepsis, stroke signs and the
  // order-set triggers), so charts coded before these rules ran are covered. Each alert fires once per admission.
  useEffect(() => {
    if (!mrn) return;
    void runConditionRules(mrn).catch(() => {});
    void processCdsForMrn(mrn).catch(() => {});
  }, [mrn]);
  if (flags.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="condition-flags">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        Conditions
      </span>
      {flags.map((f) => (
        <span
          key={f.label}
          title={`${f.title} — code ${f.matched} is in the published value set`}
          className="inline-flex items-center rounded-full border border-info/50 bg-info-soft px-2 py-0.5 text-[10.5px] font-bold text-foreground"
        >
          {f.label}
        </span>
      ))}
    </div>
  );
}
