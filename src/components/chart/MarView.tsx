import { EmptyState } from "@/components/common/EmptyState";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { formatDateTime } from "@/lib/format";
import { MedStatusBadge } from "@/components/chart/badges";
import { useMeds } from "@/components/chart/chart-data";
import { tdClass, thClass } from "@/components/chart/styles";

export function MarView({
  patientId,
  mrn,
  complaint,
}: {
  patientId: string;
  mrn: string;
  complaint: string | null;
}) {
  const rows = useMeds(patientId, mrn, complaint);
  if (rows === null)
    return (
      <div className="p-3">
        <TableSkeleton rows={3} columns={5} />
      </div>
    );
  if (rows.length === 0)
    return <EmptyState description="No medication orders have been placed for this patient yet." />;
  return (
    <table className="w-full">
      <thead>
        <tr>
          <th className={thClass}>Medication</th>
          <th className={thClass}>Dose</th>
          <th className={thClass}>Route</th>
          <th className={thClass}>Status</th>
          <th className={thClass}>Administered At</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="hover:bg-slate-50">
            <td className={`${tdClass} font-semibold`}>
              {r.medication_name ?? r.drug_name ?? r.medication ?? "—"}
            </td>
            <td className={`${tdClass} font-mono`}>{r.dose ?? "—"}</td>
            <td className={`${tdClass} font-mono`}>{r.route ?? "—"}</td>
            <td className={tdClass}>
              <MedStatusBadge status={r.status} />
            </td>
            <td className={`${tdClass} font-mono text-[11px] text-slate-600`}>
              {formatDateTime(r.administered_at)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
