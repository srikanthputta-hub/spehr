import { ThemeToggle } from "@/components/ui/theme-toggle";

export const SIMULATION_LABEL = "SIMULATION · SYNTHETIC DATA";

/**
 * Permanent notice above every screen and at the top of a printed page that nothing here is a real record. Neutral
 * grey on purpose: red and amber are reserved for clinical severity. It stays above dialogs, which are sized to clear
 * it (--sim-strip-h in styles.css). The theme switch sits here because the strip is on every page.
 */
export function SimulationStrip() {
  return (
    <aside
      aria-label="Simulation notice"
      data-testid="simulation-strip"
      className="on-dark sticky top-0 z-[60] flex h-[var(--sim-strip-h)] items-center justify-center overflow-hidden whitespace-nowrap bg-slate-600 px-3 text-[11px] font-semibold tracking-[0.14em] text-white print:static print:border-b print:border-slate-400 print:bg-white print:text-slate-700"
    >
      {SIMULATION_LABEL}
      <ThemeToggle className="absolute inset-y-0 right-1 max-md:h-[var(--sim-strip-h)] print:hidden" />
    </aside>
  );
}
