import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/**
 * StatusBadge — the shared semantic-status badge.
 *
 * Always pairs a soft-tinted background with a matching text color AND a
 * short text label (never color alone — see the design-system charter's
 * badge rule). Uses only the semantic-status token tier (success / warning
 * / critical / info / neutral), never the brand hue.
 */
const statusBadgeVariants = cva(
  "inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-2xs font-semibold leading-none transition-colors",
  {
    variants: {
      status: {
        success: "border-success-line bg-success-soft text-success",
        warning: "border-warning-line bg-warning-soft text-warning",
        critical: "border-critical-line bg-critical-soft text-critical",
        info: "border-info-line bg-info-soft text-info",
        neutral: "border-neutral/30 bg-neutral-soft text-neutral",
      },
    },
    defaultVariants: {
      status: "neutral",
    },
  },
);

export interface StatusBadgeProps
  extends
    Omit<React.HTMLAttributes<HTMLSpanElement>, "children">,
    VariantProps<typeof statusBadgeVariants> {
  /** Short text label — required, since color alone must never carry meaning. */
  label: string;
  /** Optional leading icon (e.g. a Lucide icon element) or status dot. */
  icon?: React.ReactNode;
}

function StatusBadge({ className, status, label, icon, ...props }: StatusBadgeProps) {
  return (
    <span className={cn(statusBadgeVariants({ status }), className)} {...props}>
      {icon}
      {label}
    </span>
  );
}

export { StatusBadge, statusBadgeVariants };
export default StatusBadge;
