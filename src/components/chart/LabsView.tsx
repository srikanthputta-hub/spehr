import { LabStatusBadge, refText, ResultValue } from "@/components/chart/badges";
import { useChart } from "@/components/chart/chart-context";
import { DataGate } from "@/components/chart/DataGate";
import { isCriticalFlag, parseResult } from "@/components/chart/logic/results";
import { tdClass, thClass } from "@/components/chart/styles";
import type { LabRow } from "@/components/chart/types";
import { formatDateTime } from "@/lib/format";
import { labLoincFor } from "@/lib/lab-loinc-map";
import { resultForSex } from "@/lib/sex-specific-labs";
import { cn } from "@/lib/utils";

/** Every released result, newest first. */
export function LabsView() {
  const { labs, results } = useChart();
  return (
    <DataGate
      data={{ ...labs, rows: results }}
      what="Laboratory results"
      empty="No lab results have been released for this patient yet."
    >
      {(rows) => (
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full md:min-w-[820px] print:min-w-0" data-testid="lab-results">
            <thead>
              <tr>
                <th className={`${thClass} md:w-[16%]`}>Test Type</th>
                <th className={`${thClass} md:w-[18%]`}>LOINC</th>
                <th className={`${thClass} md:w-[11%]`}>Status</th>
                <th className={`${thClass} md:w-[25%]`}>Result Value</th>
                <th className={`${thClass} md:w-[14%]`}>Ordered By</th>
                <th className={`${thClass} md:w-[16%]`}>Time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <LabResultRow key={r.id} row={r} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </DataGate>
  );
}

function LabResultRow({ row }: { row: LabRow }) {
  const { patient } = useChart();
  const loinc = labLoincFor(row);
  const result = parseResult(row.test_type, row.result_value, patient.gender);
  const report = resultForSex(row.test_type, row.result_value, patient.gender)?.trim() ?? "";
  return (
    <tr className={cn(isCriticalFlag(result.flag) ? "bg-critical-soft" : "hover:bg-slate-50")}>
      <td className={`${tdClass} font-semibold`}>{row.test_type ?? "Unnamed test"}</td>
      <td className={tdClass}>
        {loinc ? (
          <>
            <span className="font-mono">{loinc.code}</span>{" "}
            <span className="text-slate-500">{loinc.display}</span>
          </>
        ) : (
          "Not coded"
        )}
      </td>
      <td className={tdClass}>
        <LabStatusBadge status={row.status} />
      </td>
      <td className={tdClass}>
        <ResultValue result={result} />
        <span className="block text-[11px] text-slate-500">{refText(result)}</span>
        {report.includes("\n") && (
          <details className="text-[max(0.75rem,11px)]">
            <summary className="cursor-pointer text-slate-600">Full report</summary>
            <p className="whitespace-pre-wrap pt-1">{report}</p>
          </details>
        )}
      </td>
      <td className={`${tdClass} text-slate-600`}>{row.ordered_by ?? "—"}</td>
      <td
        className={`${tdClass} whitespace-nowrap font-mono text-[11px] print:whitespace-normal text-slate-600`}
      >
        {formatDateTime(row.created_at)}
      </td>
    </tr>
  );
}
