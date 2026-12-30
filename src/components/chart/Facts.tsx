import type { ReactNode } from "react";
import { NOT_RECORDED } from "@/components/chart/patient-fields";
import { cn } from "@/lib/utils";

/** Labels and values as ruled lines. */
export function Facts({ rows }: { rows: [label: string, value: ReactNode][] }) {
  return (
    <dl className="text-sm">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="grid min-h-7 grid-cols-[140px_minmax(0,1fr)] items-center gap-x-2 border-b border-line px-2 py-0.5 last:border-0"
        >
          <dt className="text-xs text-ink-3">{label}</dt>
          <dd className={cn("tabular-nums", value === NOT_RECORDED && "text-ink-3")}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
