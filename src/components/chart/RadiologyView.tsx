import { formatDateTime } from "@/lib/format";
import { imagingCodesLine } from "@/lib/imaging-codes";
import { FlagText, RadStatusBadge } from "@/components/chart/badges";
import { useChart } from "@/components/chart/chart-context";
import { DataGate } from "@/components/chart/DataGate";
import { isCriticalImaging } from "@/components/chart/logic/timeline";
import type { RadRow } from "@/components/chart/types";
import { tdClass, thClass } from "@/components/chart/styles";

export function RadiologyView() {
  const { imaging } = useChart();
  return (
    <DataGate
      data={imaging}
      what="Imaging"
      empty="No radiology or imaging orders have been placed for this patient yet."
    >
      {(rows) => <ImagingTable rows={rows} />}
    </DataGate>
  );
}

function ImagingTable({ rows }: { rows: RadRow[] }) {
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="w-full min-w-[680px] md:min-w-[820px] print:min-w-0">
        <thead>
          <tr>
            <th className={`${thClass} md:w-[22%]`}>Exam Type</th>
            <th className={`${thClass} md:w-[12%]`}>Status</th>
            <th className={`${thClass} md:w-[36%]`}>Report / Impression</th>
            <th className={`${thClass} md:w-[14%]`}>Ordered By</th>
            <th className={`${thClass} md:w-[16%]`}>Time</th>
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
                  <div className="text-[11px] font-normal text-muted-foreground mt-0.5">
                    {[r.modality, r.body_part].filter(Boolean).join(" · ") || null}
                  </div>
                  <div className="text-[11px] font-normal text-muted-foreground">
                    {imagingCodesLine(r)}
                  </div>
                </td>
                <td className={tdClass}>
                  <RadStatusBadge status={r.status} />
                </td>
                <td className={tdClass}>
                  {resulted && hasBody ? (
                    <div className="space-y-1">
                      {isCriticalImaging(r) && <FlagText flag="critical" />}
                      {r.image_url ? (
                        <a
                          href={r.image_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block rounded border border-border overflow-hidden bg-black/5 hover:opacity-90 transition-opacity w-fit"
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
                        <div className="text-[max(0.75rem,11px)] font-semibold text-foreground">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-success mr-1">
                            Impression:
                          </span>
                          {r.impression}
                        </div>
                      ) : null}
                      {r.report_text ? (
                        <div className="text-[max(0.75rem,11px)] text-foreground whitespace-pre-wrap leading-relaxed">
                          {r.report_text}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <span className="text-muted-foreground">Awaiting radiologist read</span>
                  )}
                </td>
                <td className={`${tdClass} text-slate-600`}>{r.requested_by ?? "—"}</td>
                <td
                  className={`${tdClass} whitespace-nowrap font-mono text-[11px] print:whitespace-normal text-slate-600`}
                >
                  {formatDateTime(r.resulted_at ?? r.ordered_at ?? r.created_at)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
