import type { ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { StatusBadge } from "@/components/common/StatusBadge";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { Button } from "@/components/ui/button";
import type { LiveRead } from "@/hooks/useWorklists";
import { cn } from "@/lib/utils";
import { dueState } from "@/lib/worklists";

/**
 * The coloured edge of a row, for its first cell. A shadow, not a border: a border on a row or cell of a collapsed
 * table is drawn half outside it, which pushes the heading out of line. The row also says in words what it means.
 */
export const ROW_STRIPE = {
  critical: "shadow-[inset_4px_0_0_var(--critical)]",
  warning: "shadow-[inset_4px_0_0_var(--warning)]",
  none: "",
} as const;

/** "Potassium: 6.9 mmol/L". The laboratory's text sometimes starts with the test's name already. */
export function namedResult(test: string | null, text: string | null): string {
  if (!test || !text) return test || text || "";
  return text.toLowerCase().startsWith(test.toLowerCase()) ? text : `${test}: ${text}`;
}

/** A long badge ("OVERDUE by 1 h 30 min") may not push the result beside it off a phone's screen. */
const WRAP_ON_PHONE = "max-sm:whitespace-normal max-sm:leading-tight";
/** A patient's name; on a phone a very long one breaks instead of widening its column. */
export const PATIENT_NAME =
  "font-semibold text-foreground underline-offset-2 hover:underline max-sm:inline-block max-sm:min-w-[72px] max-sm:[overflow-wrap:anywhere]";

/** "Due in 12 min", or "OVERDUE by 5 min" with an icon: the state is never colour alone. */
export function DueBadge({ dueAt, now }: { dueAt: number | null; now: number }) {
  if (dueAt === null) return <span className="text-xs text-muted-foreground">No set time</span>;
  const due = dueState(dueAt, now);
  return due.overdue ? (
    <StatusBadge
      status="critical"
      label={due.label}
      icon={<AlertTriangle className="h-3 w-3" aria-hidden="true" />}
      className={cn(WRAP_ON_PHONE, "font-bold")}
    />
  ) : (
    <StatusBadge status="neutral" label={due.label} className={WRAP_ON_PHONE} />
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
          className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-foreground"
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
      {read.data ? (
        children(read.data)
      ) : read.error ? null : (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <TableSkeleton rows={5} columns={5} />
        </div>
      )}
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
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2 min-h-12">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {note && <div className="text-xs text-muted-foreground">{note}</div>}
        {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
      </div>
      {children}
    </section>
  );
}

/** The heading row, as on the other boards. */
export const THEAD = "border-b border-slate-300 bg-slate-100";
export const TH =
  "whitespace-nowrap px-3 py-2 text-left text-[10px] font-bold uppercase tracking-[0.14em] text-slate-600 first:pl-4 last:pr-4 max-sm:px-1.5 max-sm:first:pl-3";
export const TD =
  "px-3 py-2 align-top text-[13px] first:pl-4 last:pr-4 max-sm:px-1.5 max-sm:first:pl-3";
export const TABLE = "w-full sm:min-w-[640px]";
/**
 * On a phone the last columns would be off the screen, and with them why a drug is held. There their content stands in
 * the column before them (PHONE_ONLY) and the columns themselves go (WIDE_ONLY).
 */
export const PHONE_ONLY = "sm:hidden";
export const WIDE_ONLY = "max-sm:hidden";

/** "MRN-1 · Room 101-A", on one line where there is room; on a phone each part stays whole on its own line. */
export function PatientMeta({ parts }: { parts: string[] }) {
  return (
    <div className="text-xs text-muted-foreground sm:whitespace-nowrap">
      {parts.map((part, i) => (
        <span key={part} className={i < 2 ? "whitespace-nowrap max-sm:block" : "max-sm:block"}>
          {i > 0 && <span className={WIDE_ONLY}> · </span>}
          {part}
        </span>
      ))}
    </div>
  );
}
