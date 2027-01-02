import type { ReactNode } from "react";
import type { Delta } from "./selectors";
import { Sparkline } from "./charts/Sparkline";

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
      className="flex min-w-0 flex-col rounded-lg border border-nd-line bg-nd-card px-3.5 pb-2.5 pt-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-0.5 text-xs font-medium text-nd-ink-2">
        <span>{label}</span>
        {tag && (
          <span className="whitespace-nowrap rounded bg-warning-soft px-1.5 text-[11px] font-normal text-nd-watch">
            {tag}
          </span>
        )}
      </div>
      <div className="mt-0.5 text-[1.3125rem] font-semibold leading-tight tracking-tight sm:text-[1.5625rem]">
        {value}
        {unit && (
          <span className="ml-1.5 text-[max(0.8125rem,11px)] font-medium tracking-normal text-nd-ink-2">
            {unit}
          </span>
        )}
      </div>
      <div className="min-h-[17px] text-[11.5px] text-nd-ink-2">{note}</div>
      {spark && (
        <div className="mt-auto pt-1.5">
          <Sparkline values={spark} />
        </div>
      )}
    </div>
  );
}

/** Change against the hours before. `good` says which direction is good news; leave it out when neither is. */
export function DeltaNote({ d, good }: { d: Delta; good?: "up" | "down" }) {
  if (!d) return <>Too few to compare</>;
  const tone =
    !good || d.pct === 0
      ? "text-nd-ink"
      : d.pct > 0 === (good === "up")
        ? "text-nd-good"
        : "text-nd-act";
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
