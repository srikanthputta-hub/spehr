import type { ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { StatusBadge } from "@/components/common/StatusBadge";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { Button } from "@/components/ui/button";
import type { LiveRead } from "@/hooks/useWorklists";
import { dueState } from "@/lib/worklists";

/** "Due in 12 min", or "OVERDUE by 5 min" with an icon: the state is never colour alone. */
export function DueBadge({ dueAt, now }: { dueAt: number | null; now: number }) {
  if (dueAt === null) return <span className="text-xs text-muted-foreground">No set time</span>;
  const due = dueState(dueAt, now);
  return due.overdue ? (
    <StatusBadge
      status="critical"
      label={due.label}
      icon={<AlertTriangle className="h-3 w-3" aria-hidden="true" />}
      className="whitespace-nowrap font-bold"
    />
  ) : (
    <StatusBadge status="neutral" label={due.label} className="whitespace-nowrap" />
  );
}

/** Loading, failed and out-of-date states, so a list that could not be read never looks empty. */
export function LiveSection<T>({
  read,
  children,
}: {
  read: LiveRead<T>;
  children: (data: T) => ReactNode;
}) {
  return (
    <>
      {read.error && (
        <div
          role="alert"
          className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-foreground"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            {read.data
              ? "This list could not be refreshed and may be out of date."
              : "This list could not be read. It may not be empty."}{" "}
            <span className="text-muted-foreground">{read.error}</span>
          </span>
          <Button size="sm" variant="outline" onClick={() => void read.refresh()}>
            <RotateCcw /> Try again
          </Button>
        </div>
      )}
      {read.data ? children(read.data) : read.error ? null : <TableSkeleton rows={5} columns={5} />}
    </>
  );
}

export function Panel({
  title,
  note,
  right,
  children,
}: {
  title: string;
  note?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {note && <div className="text-xs text-muted-foreground">{note}</div>}
        {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
      </div>
      {children}
    </section>
  );
}

export const TH = "px-3 py-2 text-left text-xs font-semibold text-muted-foreground";
export const TD = "px-3 py-2 align-top text-sm";
