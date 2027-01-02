import { useMemo } from "react";
import { Activity } from "lucide-react";
import { InlineError } from "@/components/common/InlineError";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import { FlagText } from "@/components/chart/badges";
import { useChart } from "@/components/chart/chart-context";
import { buildTimeline, type EventType } from "@/components/chart/logic/timeline";
import { Card } from "@/components/chart/WidgetHeader";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const PILL: Record<EventType, string> = {
  Admission: "bg-indigo-100 text-indigo-800 ring-indigo-300",
  Medication: "bg-emerald-100 text-emerald-800 ring-emerald-300",
  Result: "bg-blue-100 text-blue-800 ring-blue-300",
  Alert: "bg-red-100 text-red-800 ring-red-300",
  Order: "bg-slate-100 text-slate-700 ring-slate-300",
  Note: "bg-slate-100 text-slate-700 ring-slate-300",
};

/** Everything that happened, newest first. */
export function ActivityView() {
  const { patient, labs, meds, doses, imaging, alerts, notes, ready } = useChart();
  const events = useMemo(
    () =>
      buildTimeline({
        patient,
        complaint: presentingComplaint(patient.chief_complaint),
        labs: labs.rows ?? [],
        meds: meds.rows ?? [],
        doses: doses.rows ?? [],
        imaging: imaging.rows ?? [],
        alerts: alerts.rows ?? [],
        notes: notes.rows ?? [],
      }),
    [patient, labs.rows, meds.rows, doses.rows, imaging.rows, alerts.rows, notes.rows],
  );
  const failed = [labs, meds, doses, imaging, alerts, notes].filter((s) => s.error);
  return (
    <Card title="Encounter Activity Timeline" icon={<Activity className="h-3.5 w-3.5" />}>
      {failed.length > 0 && (
        <div className="p-2">
          <InlineError
            message="Some events could not be read; this timeline is incomplete."
            onRetry={() => failed.forEach((s) => s.reload())}
          />
        </div>
      )}
      {!ready ? (
        <div className="p-3">
          <CardSkeleton lines={4} />
        </div>
      ) : (
        <ol className="divide-y divide-slate-200" data-testid="chart-timeline">
          {events.map((e) => (
            <li
              key={e.id}
              data-type={e.type}
              className="grid grid-cols-[1fr_auto] items-start gap-x-3 gap-y-1 px-3 py-2 text-[max(0.75rem,11px)] sm:grid-cols-[150px_92px_1fr]"
            >
              <span className="font-mono text-[11px] leading-[18px] text-slate-600">
                {formatDateTime(e.at, { empty: "Time not recorded" })}
              </span>
              <span
                className={cn(
                  "inline-flex justify-center rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ring-1 ring-inset",
                  PILL[e.type],
                )}
              >
                {e.type}
              </span>
              <div className="col-span-2 min-w-0 sm:col-span-1">
                <div className="font-semibold text-slate-800">
                  {e.title}{" "}
                  {e.critical &&
                    (e.type === "Alert" ? (
                      <span className="text-[11px] text-critical">Awaiting review</span>
                    ) : (
                      <FlagText flag="critical" />
                    ))}
                </div>
                {e.detail && (
                  <div className="text-[max(0.75rem,11px)] text-slate-600">{e.detail}</div>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
