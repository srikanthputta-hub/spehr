/** Class names shared by the chart's own tables and cards. Colours are theme tokens, so light and dark both work. */
export const widgetBox = "min-w-0 border border-border bg-card text-card-foreground";
export const panelClass = widgetBox;
export const thClass =
  "h-7 px-2 text-left text-xs font-semibold text-muted-foreground border-b border-border bg-muted whitespace-nowrap";
export const tdClass = "px-2 py-1 text-sm text-foreground border-b border-border align-top";
/** Status text pulled toward the ink colour: the plain tokens fall below 4.5:1 on a card. */
export const criticalText =
  "text-[color-mix(in_oklab,var(--critical)_80%,var(--foreground))] font-bold";
export const warningText =
  "text-[color-mix(in_oklab,var(--warning)_62%,var(--foreground))] font-semibold";
export const linkButton = "rounded-sm text-xs text-teal hover:underline";
export const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-input bg-card px-2 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50";
/** Lets an anchor stop below the pinned toolbar, banner and tabs. */
export const anchorOffset = "scroll-mt-[calc(var(--sim-strip-h)+6rem)]";
