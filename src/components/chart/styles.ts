/** Class names shared by the chart's own tables and cards. */
export const widgetBox =
  "min-w-0 overflow-hidden rounded-md border border-slate-300 bg-white shadow-[0_1px_0_rgba(0,0,0,0.04)]";
export const panelClass = "rounded-md border border-slate-300 bg-white shadow-sm";
/** Closer columns on a phone, so a held order's status and a critical value show without scrolling. */
export const thClass =
  "h-8 whitespace-nowrap px-2 first:pl-3 last:pr-3 text-left md:px-3 print:whitespace-normal print:px-1.5 text-[10px] uppercase tracking-wider text-slate-600 font-bold border-b border-slate-300 bg-slate-100";
export const tdClass =
  "px-2 py-2 first:pl-3 last:pr-3 md:px-3 print:px-1.5 text-[max(0.75rem,11px)] text-slate-800 border-b border-slate-200 align-top";
/** Status text pulled toward the ink colour: the plain tokens fall below 4.5:1 on a card. */
export const criticalText =
  "text-[color-mix(in_oklab,var(--critical)_80%,var(--foreground))] font-bold";
export const warningText =
  "text-[color-mix(in_oklab,var(--warning)_62%,var(--foreground))] font-semibold";
