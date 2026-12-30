import type { ReactNode } from "react";
import { tdClass, thClass } from "@/components/chart/styles";
import { cn } from "@/lib/utils";

export interface CarePlanRow {
  name: string;
  /** What is on file. Nothing here may come from the suggestion. */
  charted: ReactNode;
  suggested: string[];
  testId?: string;
}

/** What is charted beside what the simulated care plan for the diagnosis suggests, so the two are never mixed up. */
export function CarePlanTable({ rows, label }: { rows: CarePlanRow[]; label: string }) {
  return (
    <div className="relative overflow-x-auto">
      <table aria-label={label} className="w-full min-w-[520px] table-fixed">
        <colgroup>
          <col className="w-44" />
          <col className="w-44" />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th className={thClass} aria-label="Subject" />
            <th className={thClass}>Charted</th>
            <th className={thClass}>Suggested for this diagnosis, not ordered (simulation)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <th scope="row" className={cn(tdClass, "text-left align-top font-semibold")}>
                {r.name}
              </th>
              <td className={cn(tdClass, "align-top text-ink-3")}>{r.charted}</td>
              <td className={cn(tdClass, "align-top")} data-testid={r.testId}>
                {r.suggested.length > 1 ? (
                  <ul>
                    {r.suggested.map((s) => (
                      <li key={s} className="py-0.5">
                        {s}
                      </li>
                    ))}
                  </ul>
                ) : (
                  (r.suggested[0] ?? <span className="text-ink-3">Nothing</span>)
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
