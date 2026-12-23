/** Class names shared by the chart's own tables and cards. Colours are theme tokens, so light and dark both work. */
export const widgetBox = "min-w-0 rounded-md border border-border bg-card text-card-foreground";
export const panelClass = widgetBox;
export const thClass =
  "h-8 px-2 text-left text-[11px] font-semibold text-muted-foreground border-b border-border bg-muted whitespace-nowrap";
export const tdClass = "px-2 py-1.5 text-[13px] text-foreground border-b border-border align-top";
/** Status text pulled toward the ink colour: the plain tokens fall below 4.5:1 on a card. */
export const criticalText =
  "text-[color-mix(in_oklab,var(--critical)_80%,var(--foreground))] font-bold";
export const warningText =
  "text-[color-mix(in_oklab,var(--warning)_62%,var(--foreground))] font-semibold";
export const linkButton =
  "rounded-sm text-[12px] font-semibold text-foreground underline underline-offset-2 hover:no-underline";
export const smallButton =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[12px] font-semibold text-foreground hover:bg-muted disabled:opacity-50";
/** Lets an anchor stop below the pinned toolbar, banner and tabs. */
export const anchorOffset = "scroll-mt-[calc(var(--sim-strip-h)+10.5rem)]";
