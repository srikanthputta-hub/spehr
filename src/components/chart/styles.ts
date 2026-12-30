/** Class names shared by the chart's own tables and panels. Colours are theme tokens, so light and dark both work. */
export const widgetBox = "min-w-0 border border-line bg-surface text-ink";
export const thClass =
  "h-7 px-2 text-left text-xs font-semibold text-ink-2 border-b border-line-strong bg-surface-3 whitespace-nowrap";
export const tdClass = "h-7 px-2 py-0.5 text-sm text-ink border-b border-line";
/** The row that names a group inside a table. */
export const groupClass =
  "h-6 border-b border-line bg-surface-2 px-2 text-left text-xs font-semibold text-ink-2";
/** Status text pulled toward the ink colour: the plain tokens fall below 4.5:1 on a card. */
export const criticalText =
  "text-[color-mix(in_oklab,var(--critical)_80%,var(--foreground))] font-bold";
export const warningText =
  "text-[color-mix(in_oklab,var(--warning)_62%,var(--foreground))] font-semibold";
export const linkButton = "cursor-pointer rounded-sm text-xs text-teal hover:underline";
/** Lets an anchor stop below what is pinned: the banner, actions and tabs, or from 1024 px only the tabs. */
export const anchorOffset =
  "scroll-mt-[calc(var(--sim-strip-h)+9rem)] lg:scroll-mt-[calc(var(--sim-strip-h)+2.75rem)]";
