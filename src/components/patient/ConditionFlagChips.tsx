import { usePatientConditionFlags } from "@/lib/condition-flags";

/** Chronic-condition chips for the chart, driven by the published value sets. Renders nothing when there are none. */
export function ConditionFlagChips({ mrn }: { mrn: string }) {
  const flags = usePatientConditionFlags(mrn);
  if (flags.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="condition-flags">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
        Conditions
      </span>
      {flags.map((f) => (
        <span
          key={f.label}
          title={`${f.title} — code ${f.matched} is in the published value set`}
          className="inline-flex items-center rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 text-[10.5px] font-bold text-sky-800"
        >
          {f.label}
        </span>
      ))}
    </div>
  );
}
