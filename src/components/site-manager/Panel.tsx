import { useId, type ReactNode } from "react";

/** One part of the site manager's page, under its heading. */
export function Panel({
  title,
  note,
  children,
}: {
  title: string;
  /** Beside the heading, in plain text. */
  note?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="border-b border-line bg-surface">
      <div className="flex min-h-7 flex-wrap items-baseline gap-x-3 border-b border-line bg-surface-3 px-3 py-1">
        <h2 id={id} className="text-sm font-semibold text-ink">
          {title}
        </h2>
        {note && <p className="text-xs text-ink-2">{note}</p>}
      </div>
      {children}
    </section>
  );
}

export const TH =
  "h-7 whitespace-nowrap border-b border-line-strong px-3 text-left text-xs font-semibold text-ink-2";
export const TD = "h-7 border-b border-line px-3 py-0.5 text-sm text-ink";
