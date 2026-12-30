import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { InlineError } from "@/components/common/InlineError";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import type { LiveRead } from "@/hooks/useWorklists";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { listName } from "@/lib/patient-name";
import type { UnitPatient } from "@/lib/worklist-data";
import { dueState } from "@/lib/worklists";
import { cn } from "@/lib/utils";

export type Patients = Map<string, UnitPatient>;

export const TH =
  "h-[26px] whitespace-nowrap border-b border-line-strong bg-surface-3 px-2 text-left text-xs font-semibold text-ink-2";
export const TD = "h-7 border-b border-line px-2 py-0.5 align-middle";

/** The table of a worklist: full width, and it scrolls inside its own box on a narrow screen. */
export function WorkTable({
  label,
  head,
  minWidth = "min-w-[720px]",
  children,
}: {
  label: string;
  head: ReactNode;
  minWidth?: string;
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table
        aria-label={label}
        className={cn(
          "w-full border-separate border-spacing-0 bg-surface text-sm tabular-nums text-ink",
          minWidth,
        )}
      >
        <thead>
          <tr>{head}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** When something is due and how that stands: "21:15 Overdue by 1 h". Red only when it is late. */
export function Due({ at, now }: { at: number | null; now: number }) {
  if (at === null) return <span className="text-ink-3">No set time</span>;
  const due = dueState(at, now);
  return (
    <span title={formatDateTime(at)}>
      <span className="whitespace-nowrap">{formatCellTime(at, now)}</span>{" "}
      <span
        className={cn(
          "whitespace-nowrap",
          due.overdue ? "font-semibold text-critical" : "text-ink-2",
        )}
      >
        {due.label}
      </span>
    </span>
  );
}

/** Bed and patient of a worklist row; the name opens the chart. */
export function PatientCells({ mrn, patients }: { mrn: string; patients: Patients }) {
  const p = patients.get(mrn);
  return (
    <>
      <td className={cn(TD, "whitespace-nowrap font-semibold")}>{p?.room ?? "—"}</td>
      <td className={cn(TD, "whitespace-nowrap")}>
        <PatientLink mrn={mrn} name={listName(p, mrn)} />
      </td>
    </>
  );
}

export function PatientLink({ mrn, name }: { mrn: string; name: string }) {
  return (
    <>
      <Link to="/patient/$mrn" params={{ mrn }} className="font-semibold text-ink hover:underline">
        {name}
      </Link>{" "}
      {name !== mrn && <span className="whitespace-nowrap text-xs text-ink-2">{mrn}</span>}
    </>
  );
}

/** The line above a list: what it is, and what can be done with it. */
export function ListBar({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface px-3 py-0.5 text-xs text-ink-2">
      <div className="min-w-0">{children}</div>
      {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
    </div>
  );
}

/** A second list on the same page. */
export function ListTitle({ children }: { children: ReactNode }) {
  return <h2 className="mr-2 inline text-sm font-semibold text-ink">{children}</h2>;
}

export function Nothing({ children }: { children: ReactNode }) {
  return <p className="border-b border-line bg-surface px-3 py-4 text-sm text-ink-2">{children}</p>;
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
        <div className="p-2">
          <InlineError
            message={`${
              read.data
                ? "This list could not be refreshed and may be out of date."
                : "This list could not be read. It may not be empty."
            } ${read.error}`}
            onRetry={() => void read.refresh()}
          />
        </div>
      )}
      {read.data ? children(read.data) : read.error ? null : <TableSkeleton rows={8} columns={6} />}
    </>
  );
}
