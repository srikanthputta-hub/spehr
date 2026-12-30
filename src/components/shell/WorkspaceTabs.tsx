import { X } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { useLocalStore } from "./local-store";
import { closeChart, openChartsStore } from "./open-charts";
import { moduleLink, useShell } from "./shell-context";

const TAB =
  "flex h-full min-w-0 max-w-56 items-center border-r border-line text-xs text-ink-2 hover:bg-surface";
const OPEN = "bg-surface font-semibold text-ink shadow-[inset_0_2px_0_var(--teal)]";

/** The page being worked on and every open chart, side by side under the application bar. */
export function WorkspaceTabs() {
  const { page, mrn, openModule } = useShell();
  const charts = useLocalStore(openChartsStore);
  return (
    <nav
      aria-label="Open work"
      data-testid="workspace-tabs"
      className="sticky top-[calc(var(--sim-strip-h)+var(--app-bar-h))] z-40 flex h-[var(--tab-row-h)] border-b border-line-strong bg-surface-3 max-md:hidden print:hidden"
    >
      <Link
        {...moduleLink(page)}
        aria-current={mrn ? undefined : "page"}
        className={cn(TAB, "shrink-0 px-3", !mrn && OPEN)}
      >
        {page.label}
      </Link>
      {charts.map((p) => (
        <span key={p.mrn} className={cn(TAB, p.mrn === mrn && OPEN)}>
          <Link
            to="/patient/$mrn"
            params={{ mrn: p.mrn }}
            aria-current={p.mrn === mrn ? "page" : undefined}
            title={`${p.name}, ${p.mrn}`}
            className="flex h-full min-w-0 items-center pl-3"
          >
            <span className="truncate">{p.name}</span>
          </Link>
          <button
            type="button"
            aria-label={`Close chart of ${p.name}`}
            onClick={() => {
              closeChart(p.mrn);
              if (p.mrn === mrn) openModule(page);
            }}
            className="mx-1 grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-ink"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </span>
      ))}
    </nav>
  );
}
