import { Link } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, ChevronRight, Loader2 } from "lucide-react";
import { useNow, useOpenCriticals } from "@/hooks/useWorklists";
import { criticalCounts, type CriticalResult } from "@/lib/worklists";
import { cn } from "@/lib/utils";

export function criticalBadge(
  results: CriticalResult[] | null,
  error: string | null,
  now: number,
): { tone: "critical" | "clear" | "unknown" | "loading"; count: number; text: string } {
  // A count that could not be refreshed is not reported as clear.
  if (error)
    return { tone: "unknown", count: 0, text: "Critical results could not be read. Open the list" };
  if (!results) return { tone: "loading", count: 0, text: "Checking critical results…" };
  const c = criticalCounts(results, now);
  const late = c.afterDischarge ? `, ${c.afterDischarge} on discharged patients` : "";
  if (c.open === 0)
    return {
      tone: c.afterDischarge ? "unknown" : "clear",
      count: 0,
      text: `No unacknowledged critical results on admitted patients${late}`,
    };
  return {
    tone: "critical",
    count: c.open,
    text: `critical result${c.open === 1 ? "" : "s"} not acknowledged${c.overdue ? `, ${c.overdue} OVERDUE` : ""}${late}`,
  };
}

const TONES = {
  critical: "border-critical/40 bg-critical-soft text-critical",
  unknown: "border-warning/40 bg-warning-soft text-foreground",
  clear: "border-border bg-card text-muted-foreground",
  loading: "border-border bg-card text-muted-foreground",
};

/** Board strip with the red count of unacknowledged critical results; opens the worklist. */
export function CriticalResultsBadge({
  facility,
  className,
}: {
  facility: string;
  className?: string;
}) {
  const { data, error } = useOpenCriticals(facility);
  const b = criticalBadge(data, error, useNow());
  return (
    <Link
      to="/worklists"
      search={{ tab: "critical" }}
      data-testid="critical-results-badge"
      className={cn(
        "group flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold shadow-sm sm:px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        TONES[b.tone],
        className,
      )}
    >
      {b.tone === "critical" ? (
        <span className="grid h-6 min-w-6 place-items-center rounded-full bg-critical px-1.5 text-xs font-bold tabular-nums text-white">
          {b.count}
        </span>
      ) : b.tone === "unknown" ? (
        <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      ) : b.tone === "loading" ? (
        <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
      ) : (
        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
      )}
      <span className="min-w-0">{b.text}</span>
      <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-xs font-medium underline-offset-2 group-hover:underline">
        Worklists
        <ChevronRight className="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
      </span>
    </Link>
  );
}
