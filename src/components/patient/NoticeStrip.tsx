import type { ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

/** One line across the chart that can be put away. `warning` needs attention; `info` is a suggestion. */
export function NoticeStrip({
  tone,
  dismissLabel,
  onDismiss,
  children,
}: {
  tone: "info" | "warning";
  dismissLabel: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-3 border-b px-3 py-1 text-sm text-ink print:hidden",
        tone === "warning"
          ? "border-warning-line bg-warning-soft"
          : "border-info-line bg-info-soft",
      )}
    >
      <div className="min-w-0 flex-1">{children}</div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={dismissLabel}
        className="grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded-sm text-ink-2 hover:text-ink"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
