import { screeningRows } from "@/lib/care-gaps";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import { useChart } from "@/components/chart/chart-context";
import { EmptyLine } from "@/components/chart/DataGate";
import { warningText } from "@/components/chart/styles";
import { cn } from "@/lib/utils";

/** Preventive care that applies to the patient's diagnoses, what is due first. */
export function CareGapsList() {
  const { careGaps } = useChart();
  if (careGaps === null)
    return (
      <div className="p-2">
        <CardSkeleton lines={1} />
      </div>
    );
  if (careGaps.length === 0)
    return <EmptyLine>No care gap rule applies to this patient&apos;s diagnoses.</EmptyLine>;
  return (
    <ul className="text-sm">
      {screeningRows(careGaps).rows.map((r) => (
        <li
          key={r.label}
          className="flex min-h-7 items-center justify-between gap-2 border-b border-line px-2 py-0.5 last:border-0"
          title={r.title}
        >
          <span>{r.label}</span>
          <span className={cn("shrink-0 text-xs", r.tone === "due" ? warningText : "text-ink-2")}>
            {r.status}
          </span>
        </li>
      ))}
    </ul>
  );
}
