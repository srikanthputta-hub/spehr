import * as React from "react";

import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * LoadingSkeleton — the shared loading-state convention.
 *
 * shadcn's `Skeleton` primitive is the right building block already; what
 * was missing was a convention for shaping it like the content it replaces
 * instead of a generic spinner. Use these for anything with a plausible
 * >500ms fetch (a table, a KPI row, a detail panel) so the layout doesn't
 * jump once data arrives.
 *
 * Reach for `Skeleton` directly for a one-off shape; reach for these when
 * the shape recurs across dashboards.
 */

export interface KpiRowSkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Number of KPI tiles to mirror. Defaults to 3. */
  count?: number;
}

function KpiRowSkeleton({ className, count = 3, ...props }: KpiRowSkeletonProps) {
  return (
    <div
      className={cn("grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4", className)}
      {...props}
    >
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm"
        >
          <Skeleton className="h-6 w-16" />
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

export interface TableSkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Number of placeholder rows. Defaults to 5. */
  rows?: number;
  /** Number of placeholder columns. Defaults to 4. */
  columns?: number;
}

function TableSkeleton({ className, rows = 5, columns = 4, ...props }: TableSkeletonProps) {
  return (
    <div role="status" className={cn("flex flex-col gap-2", className)} {...props}>
      <span className="sr-only">Loading…</span>
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex items-center gap-4 border-b border-border py-2 last:border-0">
          {Array.from({ length: columns }).map((_, c) => (
            <Skeleton key={c} className={cn("h-4", c === 0 ? "w-1/4" : "flex-1")} />
          ))}
        </div>
      ))}
    </div>
  );
}

export interface CardSkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Number of body lines to mirror below the title bar. Defaults to 3. */
  lines?: number;
}

function CardSkeleton({ className, lines = 3, ...props }: CardSkeletonProps) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3",
        className,
      )}
      {...props}
    >
      <Skeleton className="h-4 w-1/3" />
      <div className="flex flex-col gap-2">
        {Array.from({ length: lines }).map((_, i) => (
          <Skeleton key={i} className="h-3 w-full last:w-2/3" />
        ))}
      </div>
    </div>
  );
}

/**
 * A number that is not known yet or could not be read. "0" is a claim about the hospital, so it is only shown once the
 * count has been read: a grey bar stands in while loading, a dash after a failure.
 */
function LoadingValue({
  loading,
  failed = false,
  children,
}: {
  loading: boolean;
  failed?: boolean;
  children: React.ReactNode;
}) {
  if (loading)
    return (
      <span className="inline-block align-middle">
        <span
          aria-hidden
          className="block h-[0.8em] w-8 animate-pulse rounded bg-current opacity-25"
        />
        <span className="sr-only">Loading</span>
      </span>
    );
  if (failed)
    return (
      <span title="This number could not be read">
        —<span className="sr-only"> could not be read</span>
      </span>
    );
  return <>{children}</>;
}

export { KpiRowSkeleton, TableSkeleton, CardSkeleton, LoadingValue };
