import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface Figure {
  label: string;
  /** Null while it is not known, or could not be read: never shown as 0. */
  value: ReactNode;
  /** After the number, e.g. "of 20". */
  note?: ReactNode;
  /** Only for a figure someone must act on. Its label has to say why. */
  tone?: "critical" | "warning";
}

/** The figures of a department on one line, above its lists. */
export function SummaryLine({
  label,
  figures,
  children,
}: {
  /** Accessible name, e.g. "The desk today". */
  label: string;
  figures: Figure[];
  /** Controls at the end of the line. */
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-5 gap-y-0.5 border-b border-line bg-surface px-3 py-0.5 text-sm">
      <dl aria-label={label} className="flex flex-wrap items-center gap-x-5 gap-y-0.5">
        {figures.map((f) => (
          <div key={f.label} className="sm:whitespace-nowrap">
            <dt className="inline text-ink-2">{f.label} </dt>
            <dd
              className={cn(
                "inline font-semibold tabular-nums text-ink",
                f.tone === "critical" && "text-critical",
                f.tone === "warning" && "text-warning",
              )}
            >
              {f.value ?? "…"}
              {f.note && <span className="font-normal text-ink-2"> {f.note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {children && <div className="ml-auto flex items-center gap-2">{children}</div>}
    </div>
  );
}
