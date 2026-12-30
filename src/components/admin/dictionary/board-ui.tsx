import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/**
 * Layout of the Auto Terminologist board: a line of counts, then one list under the other. A closed list keeps its rows
 * on the page, so that an agent reading the page still finds them.
 */

/** One list of the board: its name and count on a bar, a line on what it holds, and its rows. */
export function BoardSection({
  id,
  testId,
  count,
  title,
  hint,
  defaultOpen = true,
  children,
}: {
  id: string;
  testId: string;
  /** Null while it is not known. */
  count: number | null;
  title: string;
  hint: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details
      id={id}
      data-testid={testId}
      data-count={count ?? 0}
      open={defaultOpen}
      className="group scroll-mt-24 border-b border-line bg-surface"
    >
      <summary className="flex min-h-7 cursor-pointer list-none flex-wrap items-center gap-x-2 border-b border-line bg-surface-3 px-2 py-0.5 hover:bg-surface-4 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="h-3.5 w-3.5 shrink-0 text-ink-3 group-open:rotate-90"
          aria-hidden
        />
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        <span className="text-sm font-semibold tabular-nums text-ink-2">{count ?? "…"}</span>
        <span className="min-w-0 basis-48 grow text-xs text-ink-3">{hint}</span>
      </summary>
      {children}
    </details>
  );
}

/** A count that jumps to its list, and opens the list first if it is closed. */
export function SummaryTile({
  targetId,
  label,
  count,
  hint,
}: {
  targetId: string;
  label: string;
  count: number | null;
  hint: string;
}) {
  return (
    <a
      href={`#${targetId}`}
      data-testid={`tile-${targetId}`}
      onClick={(e) => {
        const el = document.getElementById(targetId);
        if (!el) return;
        e.preventDefault();
        if (el instanceof HTMLDetailsElement) el.open = true;
        el.scrollIntoView({ block: "start" });
      }}
      className="grid grid-cols-[1fr_auto] gap-x-2 px-3 py-1.5 hover:bg-teal-soft"
    >
      <div className="text-xs font-semibold text-ink-2">{label}</div>
      <div className="row-span-2 self-center text-lg font-semibold tabular-nums text-ink">
        {count ?? "…"}
      </div>
      <div className="text-xs text-ink-3">{hint}</div>
    </a>
  );
}

/** Show the first `limit` items; a button reveals the rest. */
export function useLimited<T>(items: T[], limit: number) {
  const [all, setAll] = useState(false);
  return {
    shown: all ? items : items.slice(0, limit),
    hidden: Math.max(0, items.length - limit),
    all,
    toggle: () => setAll((v) => !v),
  };
}

export function ShowMore({
  hidden,
  all,
  toggle,
  noun = "items",
}: {
  hidden: number;
  all: boolean;
  toggle: () => void;
  noun?: string;
}) {
  if (hidden === 0) return null;
  return (
    <button
      type="button"
      onClick={toggle}
      className="cursor-pointer px-3 py-1.5 text-xs font-semibold text-teal underline-offset-2 hover:underline"
    >
      {all ? "Show fewer" : `Show all (${hidden} more ${noun})`}
    </button>
  );
}

/** The quiet line shown when a list has nothing in it. */
export function EmptyNote({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="px-3 py-2 text-sm text-ink-3" data-testid={testId}>
      {children}
    </p>
  );
}

/** One row of a board list: what it is on the left, what can be done with it on the right. */
export const rowCls =
  "flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-3 py-1.5 text-sm last:border-b-0 hover:bg-teal-soft";
