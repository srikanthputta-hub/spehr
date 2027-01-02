import type { ReactNode } from "react";
import { InlineError } from "@/components/common/InlineError";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import { readFailed } from "@/lib/read-error";
import type { Loaded } from "@/components/chart/chart-context";

/** Loading, failed or empty state of one read; `children` once there are rows. A failure never reads as "none". */
export function DataGate<T>({
  data,
  what,
  empty,
  children,
}: {
  data: Loaded<T>;
  /** Named in the error: "Laboratory results". */
  what: string;
  /** Shown when there are no rows. */
  empty: string;
  children: (rows: T[]) => ReactNode;
}) {
  const failed = data.error && (
    <div className="p-2">
      <InlineError
        message={
          readFailed(what, data.error) + (data.rows ? " What is shown may be out of date." : "")
        }
        onRetry={data.reload}
      />
    </div>
  );
  if (data.rows === null)
    return (
      failed || (
        <div className="p-3">
          <CardSkeleton lines={2} />
        </div>
      )
    );
  return (
    <>
      {failed}
      {data.rows.length === 0 ? <EmptyLine>{empty}</EmptyLine> : children(data.rows)}
    </>
  );
}

/** One plain line for an empty card, the same everywhere in the chart. */
export const EmptyLine = ({ children }: { children: ReactNode }) => (
  <p className="px-3 py-2 text-[max(0.75rem,11px)] text-muted-foreground">{children}</p>
);
