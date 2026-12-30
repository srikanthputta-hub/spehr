import { useEffect, useRef, type ReactNode } from "react";
import { anchorOffset } from "@/components/chart/styles";
import { cn } from "@/lib/utils";

/**
 * A list on the left and the chosen item on the right, for documents that are read one at a time. Below `lg` the item
 * comes after the list and is scrolled into view when another one is chosen. On paper every document prints.
 */
export function ListReader({
  label,
  list,
  reader,
  readerLabel,
  chosen,
  print,
}: {
  /** Names the list, e.g. "Notes". */
  label: string;
  list: ReactNode;
  reader: ReactNode;
  readerLabel: string;
  /** Changes when another item is chosen. */
  chosen: string | null;
  print: ReactNode;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const before = useRef(chosen);
  useEffect(() => {
    if (before.current === chosen) return;
    // What a page opens with must not pull a phone past the list.
    const opening = before.current === null;
    before.current = chosen;
    if (!opening && window.matchMedia("(max-width: 1023px)").matches)
      pane.current?.scrollIntoView({ block: "start" });
  }, [chosen]);
  return (
    <>
      <div className="lg:grid lg:min-h-72 lg:grid-cols-[320px_minmax(0,1fr)] print:hidden">
        <nav aria-label={label} className="min-w-0 border-line max-lg:border-b lg:border-r">
          {list}
        </nav>
        <div
          ref={pane}
          role="region"
          aria-label={readerLabel}
          className={cn("min-w-0 px-4 py-3", anchorOffset)}
        >
          {reader}
        </div>
      </div>
      <div className="hidden space-y-4 px-2 py-2 print:block">{print}</div>
    </>
  );
}

/** One document of the list, in two lines. */
export function ListRow({
  current,
  onChoose,
  title,
  end,
  detail,
  tone,
}: {
  current: boolean;
  onChoose: () => void;
  title: ReactNode;
  /** Right end of the first line, normally the time. */
  end?: ReactNode;
  detail: ReactNode;
  tone?: "critical";
}) {
  return (
    <button
      type="button"
      aria-current={current || undefined}
      onClick={onChoose}
      className={cn(
        "block min-h-10 w-full cursor-pointer border-b border-l-4 border-line px-2 py-1 text-left outline-offset-[-2px]",
        tone === "critical"
          ? "border-l-critical"
          : current
            ? "border-l-teal"
            : "border-l-transparent",
        current ? "bg-teal-soft" : "hover:bg-surface-3",
      )}
    >
      <span className="flex items-baseline justify-between gap-2 text-sm">
        <span className="min-w-0 font-semibold text-ink">{title}</span>
        {end && <span className="shrink-0 text-xs tabular-nums text-ink-2">{end}</span>}
      </span>
      <span className="block text-xs text-ink-2">{detail}</span>
    </button>
  );
}

/** Heading and signature line of the document being read. */
export function ReaderHead({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <header className="mb-2 border-b border-line pb-1.5">
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      <p className="text-xs text-ink-2">{children}</p>
    </header>
  );
}
