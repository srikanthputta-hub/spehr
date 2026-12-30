import type { ReactNode } from "react";
import type { Loaded } from "./insights";
import { utcTime } from "./format";
import { toolbarButton } from "./tokens";

/**
 * Loading and error states of a page's own data, inside the shell. After a failed refresh the last good figures stay,
 * with their age.
 */
export function PageGate<T extends { as_of: string }>({
  load,
  what,
  source,
  onRetry,
  children,
}: {
  load?: Loaded<T>;
  /** "quality figures" */
  what: string;
  /** database function behind the page, for the error text */
  source: string;
  onRetry: () => void;
  children: (data: T) => ReactNode;
}) {
  const data = load?.data;
  if (data)
    return (
      <>
        {load.failed && (
          <p
            role="status"
            className="mb-3 border-l-2 border-warning bg-warning-soft px-3 py-1.5 text-nd-ink"
          >
            Could not refresh the {what}. Showing data from {utcTime(data.as_of)} UTC.
          </p>
        )}
        {children(data)}
      </>
    );
  if (load?.failed)
    return (
      <div role="alert" className="border border-nd-line bg-nd-card px-6 py-8 text-center">
        <p className="text-base font-semibold">The {what} could not be loaded</p>
        <p className="mx-auto mt-1 max-w-md text-nd-ink-2">
          The page keeps retrying by itself. If this persists, check that the database function{" "}
          <code>{source}</code> is installed.
        </p>
        <button type="button" onClick={onRetry} className={`${toolbarButton} mt-3`}>
          Try again
        </button>
      </div>
    );
  const box = "border border-nd-line bg-nd-card";
  return (
    <div aria-busy="true" className="grid grid-cols-12 gap-2">
      <span className="sr-only">Loading {what}</span>
      <div className="col-span-12 grid grid-cols-2 gap-2 min-[640px]:grid-cols-3 min-[1100px]:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className={`${box} h-[92px]`} />
        ))}
      </div>
      <div className={`${box} col-span-12 h-[316px] min-[1100px]:col-span-5`} />
      <div className={`${box} col-span-12 h-[316px] min-[1100px]:col-span-7`} />
    </div>
  );
}
