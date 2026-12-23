import { CircleDashed, Hand, Zap } from "lucide-react";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";

/** The heading of a page. Facility, role, sign-out and navigation are in the shell (components/shell). */
export function BoardHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  const automationEnabled = useAutomationEnabled();
  return (
    <header className="flex items-center justify-between gap-3 border-b border-border bg-card px-3 py-2 md:px-6 md:py-3">
      <div className="min-w-0 leading-tight">
        <h1 className="truncate text-base font-semibold text-foreground">{title}</h1>
        {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
      </div>
      <span
        title={
          automationEnabled === null
            ? "Reading the automation setting; no AI engine runs until it is known"
            : automationEnabled
              ? "AI engines are running across the hospital network"
              : "All AI engines paused — every action must be performed manually"
        }
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-semibold ${
          automationEnabled === null
            ? "bg-muted text-muted-foreground"
            : automationEnabled
              ? "bg-success-soft text-success"
              : "bg-warning-soft text-warning"
        }`}
      >
        {automationEnabled === null ? (
          <CircleDashed className="h-3 w-3" aria-hidden />
        ) : automationEnabled ? (
          <Zap className="h-3 w-3" aria-hidden />
        ) : (
          <Hand className="h-3 w-3" aria-hidden />
        )}
        <span className="max-sm:sr-only">
          {automationEnabled === null
            ? "Checking mode"
            : automationEnabled
              ? "AI Engines"
              : "Manual Mode"}
        </span>
      </span>
    </header>
  );
}
