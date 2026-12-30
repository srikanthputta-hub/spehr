import type { ReactNode } from "react";
import type { Delta } from "./selectors";
import { Sparkline } from "./charts/Sparkline";
import { Tag } from "./ChartCard";

/** Separate from the app's KpiTile, which leaves out sparklines on purpose. */
export function KpiCard({
  label,
  value,
  unit,
  note,
  tag,
  spark,
}: {
  label: string;
  value: string;
  unit?: string;
  note?: ReactNode;
  /** names a filter the figure cannot honour, as on ChartCard */
  tag?: string | false;
  spark?: number[];
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex min-w-0 flex-col border-b border-r border-nd-line bg-nd-card px-3 py-1.5"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-0.5 text-xs font-semibold text-nd-ink-2">
        <span>{label}</span>
        {tag && <Tag>{tag}</Tag>}
      </div>
      <div className="text-2xl font-semibold leading-tight tabular-nums">
        {value}
        {unit && <span className="ml-1.5 text-sm font-normal text-nd-ink-2">{unit}</span>}
      </div>
      <div className="min-h-[17px] text-xs text-nd-ink-2">{note}</div>
      {spark && (
        <div className="mt-auto pt-1.5">
          <Sparkline values={spark} />
        </div>
      )}
    </div>
  );
}

/**
 * Change against the hours before. `good` says which direction is good news, so that a turn for the worse stands out;
 * leave it out when neither is.
 */
export function DeltaNote({ d, good }: { d: Delta; good?: "up" | "down" }) {
  if (!d) return <>Too few to compare</>;
  const tone = good && d.pct !== 0 && d.pct > 0 !== (good === "up") ? "text-nd-watch" : "";
  return (
    <>
      <span className={`font-semibold ${tone}`}>
        {d.pct !== 0 && <span aria-hidden>{d.pct > 0 ? "▲ " : "▼ "}</span>}
        <span className="sr-only">{d.pct > 0 ? "up " : d.pct < 0 ? "down " : ""}</span>
        {Math.abs(d.pct)}%
      </span>{" "}
      last {d.hours}h vs prior {d.hours}h
    </>
  );
}
