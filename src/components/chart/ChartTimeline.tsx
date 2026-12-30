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
import { criticalText, groupClass, tdClass } from "@/components/chart/styles";
import { Section } from "@/components/chart/WidgetHeader";
import { Button } from "@/components/ui/button";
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
    <Section id="timeline" title="Timeline">
      <div
        role="group"
        aria-label="Show event types"
        className="flex flex-wrap gap-1 border-b border-line px-2 py-1 print:hidden"
      >
        <Button
          size="sm"
          variant={types.size === 0 ? "default" : "outline"}
          aria-pressed={types.size === 0}
          onClick={() => setTypes(new Set())}
        >
          All {events.length}
        </Button>
        {EVENT_TYPES.map((t) => (
          <Button
            key={t}
            size="sm"
            variant={types.has(t) ? "default" : "outline"}
            aria-pressed={types.has(t)}
            onClick={() => toggle(t)}
          >
            {t} {counts[t]}
          </Button>
        ))}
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
        <div className="p-2">
          <CardSkeleton lines={4} />
        </div>
      ) : shown.length === 0 ? (
        <EmptyLine>No events of this type.</EmptyLine>
      ) : (
        <table className="w-full" data-testid="chart-timeline" aria-label="Timeline">
          {days.map((d) => (
            <tbody key={d}>
              <tr>
                <th colSpan={3} scope="rowgroup" className={groupClass}>
                  {d}
                </th>
              </tr>
              {shown
                .filter((e) => formatDate(e.at, { empty: "Time not recorded" }) === d)
                .map((e) => (
                  <tr key={e.id} data-type={e.type}>
                    <td className={cn(tdClass, "w-20 whitespace-nowrap align-top tabular-nums")}>
                      {formatTime(e.at, { empty: "" })}
                    </td>
                    <td className={cn(tdClass, "w-28 align-top text-ink-2 max-sm:hidden")}>
                      {e.type}
                    </td>
                    <td className={cn(tdClass, "align-top")}>
                      <span className="font-semibold">{e.title}</span>{" "}
                      {e.critical && e.type === "Alert" ? (
                        <span className={cn("text-xs", criticalText)}>Awaiting review</span>
                      ) : (
                        e.critical && <FlagText flag="critical" />
                      )}{" "}
                      {e.detail && <span className="text-ink-2">{e.detail}</span>}
                    </td>
                  </tr>
                ))}
            </tbody>
          ))}
        </table>
      )}
    </Section>
  );
}
