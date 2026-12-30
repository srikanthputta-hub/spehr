import { useChart } from "@/components/chart/chart-context";

/** Diagnoses with their ICD-10 code and where each comes from. */
export function ProblemList() {
  const { problems } = useChart();
  return (
    <ul className="text-sm" data-testid="problem-list">
      {problems.map((p) => (
        <li
          key={p.name}
          className="flex min-h-7 items-center justify-between gap-2 border-b border-line px-2 py-0.5 last:border-0"
        >
          <span className="min-w-0 font-semibold">
            {p.name}
            {p.icd10 && <span className="ml-1.5 text-xs font-normal text-ink-3">{p.icd10}</span>}
          </span>
          <span className="shrink-0 text-xs text-ink-3">{p.kind}</span>
        </li>
      ))}
    </ul>
  );
}
