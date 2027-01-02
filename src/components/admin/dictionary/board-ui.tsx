import { useState, type ReactNode } from "react";

/**
 * Layout pieces for the Auto Terminologist board: a collapsible card, a summary tile and a "show more" helper.
 * Presentation only. Section content stays in the DOM when a card is collapsed.
 */

export type Tone = "slate" | "amber" | "rose" | "sky" | "emerald";

const TILE_TONE: Record<Tone, string> = {
  slate: "border-slate-200 bg-white text-slate-900",
  amber: "border-amber-300 bg-amber-50 text-amber-950",
  rose: "border-rose-300 bg-rose-50 text-rose-950",
  sky: "border-sky-300 bg-sky-50 text-sky-950",
  emerald: "border-emerald-300 bg-emerald-50 text-emerald-950",
};

const PILL_TONE: Record<Tone, string> = {
  slate: "bg-slate-100 text-slate-700",
  amber: "bg-amber-100 text-amber-900",
  rose: "bg-rose-100 text-rose-900",
  sky: "bg-sky-100 text-sky-900",
  emerald: "bg-emerald-100 text-emerald-900",
};

/** A count badge: "0" is quiet grey, anything else takes the section's tone. */
export function CountPill({ n, tone }: { n: number | null; tone: Tone }) {
  return (
    <span
      className={`inline-flex min-w-[1.75rem] items-center justify-center rounded-full px-2 py-0.5 text-xs font-bold ${
        n ? PILL_TONE[tone] : "bg-slate-100 text-slate-500"
      }`}
    >
      {n ?? "…"}
    </span>
  );
}

/**
 * One collapsible card with a consistent header: title, count, one-line hint. Keeps `data-testid` and `data-count`
 * on the card so existing selectors and agents still find the list.
 */
export function BoardSection({
  id,
  testId,
  count,
  title,
  hint,
  tone = "slate",
  defaultOpen = true,
  children,
}: {
  id: string;
  testId: string;
  count: number | null;
  title: string;
  hint: string;
  tone?: Tone;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details
      id={id}
      data-testid={testId}
      data-count={count ?? 0}
      open={defaultOpen}
      className="group scroll-mt-4 rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-0.5 rounded-xl px-4 py-3 hover:bg-slate-50 md:px-5 [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden="true"
          className="w-3 shrink-0 text-center text-xs text-slate-400 transition-transform group-open:rotate-90"
        >
          ▶
        </span>
        <h2 className="text-base font-semibold text-navy-ink">{title}</h2>
        <CountPill n={count} tone={tone} />
        <span className="basis-full pl-6 text-xs text-slate-500 md:min-w-0 md:flex-1 md:basis-0 md:pl-0">
          {hint}
        </span>
      </summary>
      <div className="border-t border-slate-100 px-4 py-1 md:px-5">{children}</div>
    </details>
  );
}

/** A summary tile that jumps to its section (opening it first if it is collapsed). */
export function SummaryTile({
  targetId,
  label,
  count,
  hint,
  tone,
}: {
  targetId: string;
  label: string;
  count: number | null;
  hint: string;
  tone: Tone;
}) {
  const active = !!count;
  return (
    <a
      href={`#${targetId}`}
      data-testid={`tile-${targetId}`}
      onClick={(e) => {
        const el = document.getElementById(targetId);
        if (!el) return;
        e.preventDefault();
        if (el instanceof HTMLDetailsElement) el.open = true;
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }}
      className={`block h-full rounded-xl border px-4 py-3 shadow-sm transition-shadow hover:shadow-md ${
        active ? TILE_TONE[tone] : TILE_TONE.slate
      }`}
    >
      <div className="text-[11px] font-semibold uppercase tracking-wide opacity-80">{label}</div>
      <div className="mt-1 text-2xl font-bold leading-none tabular-nums">{count ?? "…"}</div>
      <div className="mt-1.5 text-balance text-xs opacity-80">{hint}</div>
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
      className="my-2 rounded-md py-1 text-xs font-semibold text-sky-700 underline underline-offset-2 hover:text-sky-900"
    >
      {all ? "Show fewer" : `Show all (${hidden} more ${noun})`}
    </button>
  );
}

/** The quiet line shown when a section has nothing in it. */
export function EmptyNote({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="py-3 text-[max(0.8125rem,11px)] text-slate-500" data-testid={testId}>
      {children}
    </p>
  );
}
