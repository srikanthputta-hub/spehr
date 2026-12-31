import type { ReactNode } from "react";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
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
        message={`${what} could not be ${data.rows ? "refreshed; this may be out of date" : "read"}.`}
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
      {data.rows.length === 0 ? (
        <EmptyState className="border-0 py-8" description={empty} />
      ) : (
        children(data.rows)
      )}
    </>
  );
}

export const EmptyLine = ({ children }: { children: ReactNode }) => (
  <p className="px-3 py-3 text-[12px] text-muted-foreground">{children}</p>
);
