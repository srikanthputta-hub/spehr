import { InlineError } from "@/components/common/InlineError";
import { houseTotal, PATIENTS_PER_NURSE, type DepartmentRow } from "@/lib/house-summary";
import { cn } from "@/lib/utils";
import { Panel, TD, TH } from "./Panel";

const figures = (r: DepartmentRow) => [
  r.patients,
  r.isolation ?? "Not known",
  r.leaving,
  r.transfers ?? "Not known",
  r.nurses,
];

/** The admitted patients by department. */
export function Departments({
  rows,
  error,
  onRetry,
}: {
  /** Null until the patients were read. */
  rows: DepartmentRow[] | null;
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <Panel title="Departments">
      {error && (
        <div className="p-3">
          <InlineError message={error} onRetry={onRetry} />
        </div>
      )}
      {!rows ? (
        !error && <p className="px-3 py-2 text-sm text-ink-2">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="px-3 py-2 text-sm text-ink-2">No patient is admitted.</p>
      ) : (
        <div
          role="region"
          aria-label="Departments, scrolls"
          tabIndex={0}
          className="overflow-x-auto"
        >
          <table className="w-full">
            <thead>
              <tr>
                <th className={TH}>Department</th>
                {[
                  "Patients",
                  "Isolation",
                  "Discharge planned today",
                  "Transfer requested",
                  `Nurses at 1 to ${PATIENTS_PER_NURSE}`,
                ].map((h) => (
                  <th key={h} className={`${TH} text-right`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...rows, houseTotal(rows)].map((r, i) => (
                <tr key={r.department} className={cn(i === rows.length && "bg-surface-2")}>
                  <th
                    scope="row"
                    className={cn(
                      TD,
                      "whitespace-nowrap text-left",
                      i < rows.length && "font-normal",
                    )}
                  >
                    {r.department}
                  </th>
                  {figures(r).map((n, c) => (
                    <td
                      key={c}
                      className={cn(
                        TD,
                        "text-right tabular-nums",
                        i === rows.length && "font-semibold",
                        n === 0 && "text-ink-3",
                      )}
                    >
                      {n}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
