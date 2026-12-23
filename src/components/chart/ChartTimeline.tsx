import { useMemo, useState } from "react";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatDate, formatTime } from "@/lib/format";
import { InlineError } from "@/components/common/InlineError";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import { FlagText } from "@/components/chart/badges";
import { useChart } from "@/components/chart/chart-context";
import { EmptyLine } from "@/components/chart/DataGate";
import {
  buildTimeline,
  countByType,
  EVENT_TYPES,
  filterEvents,
  type EventType,
} from "@/components/chart/logic/timeline";
import { Card } from "@/components/chart/WidgetHeader";
import { cn } from "@/lib/utils";

/** Everything that happened, newest first, by day. Choosing types narrows the list; none chosen shows all. */
export function ChartTimeline() {
  const { patient, labs, meds, doses, imaging, alerts, notes, ready } = useChart();
  const [types, setTypes] = useState<ReadonlySet<EventType>>(new Set());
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
  const counts = countByType(events);
  const shown = filterEvents(events, types);
  const failed = [labs, meds, doses, imaging, alerts, notes].filter((s) => s.error);
  const days = [...new Set(shown.map((e) => formatDate(e.at, { empty: "Time not recorded" })))];
  const toggle = (t: EventType) =>
    setTypes((cur) => {
      const next = new Set(cur);
      if (!next.delete(t)) next.add(t);
      return next;
    });

  return (
    <Card id="timeline" title="Timeline">
      <div role="group" aria-label="Show event types" className="flex flex-wrap gap-1.5 px-3 pt-2">
        {EVENT_TYPES.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={types.has(t)}
            onClick={() => toggle(t)}
            className={cn(
              "h-7 rounded-full border border-border px-2.5 text-[12px] font-semibold",
              types.has(t)
                ? "bg-primary text-primary-foreground"
                : "bg-card text-foreground hover:bg-muted",
            )}
          >
            {t} {counts[t]}
          </button>
        ))}
        {types.size > 0 && (
          <button
            type="button"
            onClick={() => setTypes(new Set())}
            className="h-7 px-1 text-[12px] font-semibold underline underline-offset-2"
          >
            Show all
          </button>
        )}
      </div>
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
      ) : shown.length === 0 ? (
        <EmptyLine>No events of this type.</EmptyLine>
      ) : (
        <div className="px-3 pb-3" data-testid="chart-timeline">
          {days.map((d) => (
            <section key={d} aria-label={d}>
              <h3 className="mt-3 border-b border-border pb-1 text-[12px] font-semibold">{d}</h3>
              <ol>
                {shown
                  .filter((e) => formatDate(e.at, { empty: "Time not recorded" }) === d)
                  .map((e) => (
                    <li
                      key={e.id}
                      data-type={e.type}
                      className="grid grid-cols-[72px_1fr] gap-x-2 border-b border-border/60 py-1.5 text-[13px] sm:grid-cols-[80px_110px_1fr]"
                    >
                      <span className="tabular-nums text-muted-foreground">
                        {formatTime(e.at, { empty: "" })}
                      </span>
                      <span className="text-muted-foreground">{e.type}</span>
                      <span className="col-start-2 min-w-0 sm:col-start-3">
                        <span className="font-semibold">{e.title}</span>{" "}
                        {e.critical && e.type === "Alert" ? (
                          <span className="text-[12px] font-bold">Awaiting review</span>
                        ) : (
                          e.critical && <FlagText flag="critical" />
                        )}
                        {e.detail && (
                          <span className="block text-[12px] text-muted-foreground">
                            {e.detail}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
              </ol>
            </section>
          ))}
        </div>
      )}
    </Card>
  );
}
