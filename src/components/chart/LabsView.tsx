import { EmptyState } from "@/components/common/EmptyState";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { severityRowVariants } from "@/components/common/SeverityRow";
import { formatDateTime } from "@/lib/format";
import { labLoincFor } from "@/lib/lab-loinc-map";
import { resultForSex } from "@/lib/sex-specific-labs";
import { cn } from "@/lib/utils";
import { LabStatusBadge, ResultValueCell } from "@/components/chart/badges";
import { useLabs } from "@/components/chart/chart-data";
import { tdClass, thClass } from "@/components/chart/styles";

export function LabsView({
  mrn,
  complaint,
  sex,
}: {
  mrn: string;
  complaint: string | null;
  sex: string | null;
}) {
  const rows = useLabs(mrn, complaint);
  if (rows === null)
    return (
      <div className="p-3">
        <TableSkeleton rows={3} columns={5} />
      </div>
    );
  if (rows.length === 0)
    return <EmptyState description="No lab orders have been placed for this patient yet." />;
  return (
    <table className="w-full">
      <thead>
        <tr>
          <th className={thClass}>Test Type</th>
          <th className={thClass}>LOINC</th>
          <th className={thClass}>Status</th>
          <th className={thClass}>Result Value</th>
          <th className={thClass}>Ordered By</th>
          <th className={thClass}>Time</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const loinc = labLoincFor(r);
          const isCritical = /\[CRITICAL[^\]]*\]/i.test(r.result_value ?? "");
          return (
            <tr
              key={r.id}
              className={cn(
                "hover:bg-slate-50",
                severityRowVariants({ severity: isCritical ? "critical" : "none" }),
              )}
            >
              <td className={`${tdClass} font-semibold`}>{r.test_type}</td>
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
                <LabStatusBadge status={r.status} />
              </td>
              <td className={tdClass}>
                <ResultValueCell value={resultForSex(r.test_type, r.result_value, sex)} />
              </td>
              <td className={`${tdClass} text-slate-600`}>{r.ordered_by ?? "—"}</td>
              <td className={`${tdClass} font-mono text-[11px] text-slate-600`}>
                {formatDateTime(r.created_at)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
