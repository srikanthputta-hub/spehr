import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { TrendChart, type TrendPoint } from "@/components/chart/TrendChart";
import type { Range } from "@/components/chart/logic/results";

/** The trend of one measurement beside its flowsheet, and under it whatever explains the values. */
export function TrendPane({
  title,
  reference,
  points,
  ranges,
  unit,
  names,
  onClose,
  children,
}: {
  title: string;
  reference: string;
  points: TrendPoint[];
  ranges: (Range | null)[];
  unit: string;
  names: [string] | [string, string];
  onClose: () => void;
  children?: ReactNode;
}) {
  const pane = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.matchMedia("(max-width: 1279px)").matches)
      pane.current?.scrollIntoView({ block: "nearest" });
  }, [title]);
  return (
    <section
      ref={pane}
      aria-label={`${title}: trend`}
      className="min-w-0 border-line bg-surface max-xl:border-t xl:border-l"
    >
      <header className="flex items-start justify-between gap-2 border-b border-line px-3 py-1.5">
        <div>
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          <p className="text-xs text-ink-2">{reference}</p>
        </div>
        <button
          type="button"
          aria-label="Close trend"
          onClick={onClose}
          className="grid h-7 w-7 shrink-0 cursor-pointer place-items-center rounded-md text-ink-2 hover:bg-surface-4 print:hidden"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </header>
      {points.length > 1 ? (
        <div className="border-b border-line p-2">
          <TrendChart points={points} ranges={ranges} unit={unit} names={names} />
        </div>
      ) : (
        <p className="border-b border-line px-3 py-2 text-sm text-ink-3">
          One value so far: no trend to draw.
        </p>
      )}
      {children}
    </section>
  );
}

/** Lays a flowsheet and its open trend out beside each other. */
export function WithPane({ children, pane }: { children: ReactNode; pane: ReactNode }) {
  return (
    <div className={pane ? "xl:grid xl:grid-cols-[minmax(0,1fr)_360px]" : undefined}>
      <div className="min-w-0">{children}</div>
      {pane}
    </div>
  );
}
