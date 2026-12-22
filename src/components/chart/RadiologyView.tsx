import { EmptyState } from "@/components/common/EmptyState";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { formatDateTime } from "@/lib/format";
import { imagingCodesLine } from "@/lib/imaging-codes";
import { RadStatusBadge } from "@/components/chart/badges";
import { useRadiology } from "@/components/chart/chart-data";
import { tdClass, thClass } from "@/components/chart/styles";

export function RadiologyView({ mrn }: { mrn: string }) {
  const rows = useRadiology(mrn);
  if (rows === null)
    return (
      <div className="p-3">
        <TableSkeleton rows={3} columns={5} />
      </div>
    );
  if (rows.length === 0)
    return (
      <EmptyState description="No radiology or imaging orders have been placed for this patient yet." />
    );
  return (
    <table className="w-full">
      <thead>
        <tr>
          <th className={thClass}>Exam Type</th>
          <th className={thClass}>Status</th>
          <th className={thClass}>Report / Impression</th>
          <th className={thClass}>Ordered By</th>
          <th className={thClass}>Time</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const s = (r.status ?? "").toLowerCase();
          const resulted =
            s === "resulted" || s === "reported" || s === "completed" || s === "final";
          const hasBody = !!(r.impression || r.report_text);
          return (
            <tr key={r.id} className="hover:bg-slate-50">
              <td className={`${tdClass} font-semibold`}>
                {r.exam_type ?? "—"}
                <div className="text-[10px] font-normal text-slate-500 mt-0.5">
                  {[r.modality, r.body_part].filter(Boolean).join(" · ") || null}
                </div>
                <div className="text-[10px] font-normal text-slate-500">{imagingCodesLine(r)}</div>
              </td>
              <td className={tdClass}>
                <RadStatusBadge status={r.status} />
              </td>
              <td className={tdClass}>
                {resulted && hasBody ? (
                  <div className="space-y-1">
                    {r.image_url ? (
                      <a
                        href={r.image_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block rounded border border-slate-200 overflow-hidden bg-black/5 hover:opacity-90 transition-opacity w-fit"
                        title="Open radiograph in new tab"
                      >
                        <img
                          src={r.image_url}
                          alt={`Radiograph: ${r.exam_type ?? "imaging"}`}
                          className="object-contain"
                          style={{ maxHeight: 200 }}
                          loading="lazy"
                        />
                      </a>
                    ) : null}
                    {r.impression ? (
                      <div className="text-[12px] font-semibold text-slate-900">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 mr-1">
                          Impression:
                        </span>
                        {r.impression}
                      </div>
                    ) : null}
                    {r.report_text ? (
                      <div className="text-[11.5px] text-slate-700 whitespace-pre-wrap leading-relaxed">
                        {r.report_text}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <span className="text-[11.5px] italic text-slate-500">
                    Awaiting radiologist read
                  </span>
                )}
              </td>
              <td className={`${tdClass} text-slate-600`}>{r.requested_by ?? "—"}</td>
              <td className={`${tdClass} font-mono text-[11px] text-slate-600`}>
                {formatDateTime(r.resulted_at ?? r.ordered_at ?? r.created_at)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
