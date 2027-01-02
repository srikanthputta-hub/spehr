import { InlineError } from "@/components/common/InlineError";
import { MedStatusBadge } from "@/components/chart/badges";
import { useChart } from "@/components/chart/chart-context";
import { DataGate } from "@/components/chart/DataGate";
import {
  alertFor,
  alertReason,
  givenTimes,
  marSections,
  medName,
  orderState,
} from "@/components/chart/logic/mar";
import { criticalText, tdClass, thClass } from "@/components/chart/styles";
import type { MedOrderRow } from "@/components/chart/types";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** One row per order of the admission: held and waiting ones first, then given, then rejected or stopped. */
export function MarView() {
  const { meds, doses } = useChart();
  const sections = meds.rows && marSections(meds.rows);
  return (
    <>
      {doses.error && (
        <div className="p-2">
          <InlineError
            message="Repeat doses could not be read. Doses already given may be missing here."
            onRetry={doses.reload}
          />
        </div>
      )}
      <DataGate
        data={{ ...meds, rows: sections && [...sections.current, ...sections.stopped] }}
        what="Medication orders"
        empty="No medication orders have been placed for this patient yet."
      >
        {(rows) => (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full md:min-w-[720px] print:min-w-0" data-testid="mar">
              <thead>
                <tr>
                  <th className={`${thClass} md:w-[34%]`}>Medication</th>
                  <th className={`${thClass} md:w-[14%]`}>Dose</th>
                  <th className={`${thClass} md:w-[11%]`}>Route</th>
                  <th className={`${thClass} md:w-[25%]`}>Status</th>
                  <th className={`${thClass} md:w-[16%]`}>Administered At</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <MedRow key={m.id} m={m} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DataGate>
    </>
  );
}

function MedRow({ m }: { m: MedOrderRow }) {
  const { doses, alerts } = useChart();
  const state = orderState(m);
  const alert = state === "held" || state === "rejected" ? alertFor(m, alerts.rows ?? []) : null;
  const given = givenTimes(m, doses.rows);
  return (
    <tr className="hover:bg-slate-50">
      <td className={tdClass}>
        <span className="font-semibold">{medName(m)}</span>
        {alert && (
          <p className={cn("text-[max(0.75rem,11px)]", criticalText)}>{alertReason(alert)}</p>
        )}
      </td>
      <td className={`${tdClass} whitespace-nowrap font-mono`}>
        {m.dose ?? "—"}
        {m.frequency && <span className="block text-[11px] text-slate-500">{m.frequency}</span>}
      </td>
      <td className={`${tdClass} whitespace-nowrap font-mono`}>{m.route ?? "—"}</td>
      <td className={tdClass}>
        <MedStatusBadge order={m} />
      </td>
      <td
        className={`${tdClass} whitespace-nowrap font-mono text-[11px] print:whitespace-normal text-slate-600`}
      >
        {given.length === 0 ? "—" : formatDateTime(given[given.length - 1])}
        {given.length > 1 && <span className="block">Last of {given.length} doses</span>}
      </td>
    </tr>
  );
}
