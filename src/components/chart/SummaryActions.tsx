import { CareGapsList } from "@/components/chart/CareGapsList";
import { useChart, useMinuteClock } from "@/components/chart/chart-context";
import { DataGate, EmptyLine } from "@/components/chart/DataGate";
import { alertReason } from "@/components/chart/logic/mar";
import { buildTasks } from "@/components/chart/logic/tasks";
import { OpenLink } from "@/components/chart/OpenLink";
import { criticalText, warningText } from "@/components/chart/styles";
import { Card } from "@/components/chart/WidgetHeader";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import { useLiveRead } from "@/hooks/useWorklists";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { loadOpenCriticals } from "@/lib/worklist-data";
import { cn } from "@/lib/utils";

/** What somebody has to do for the patient next. */
export function TasksCard() {
  const {
    patient,
    labs,
    meds,
    doses,
    alerts,
    imaging,
    cds,
    goTo,
    openProtocol,
    ready,
    dischargedAt,
  } = useChart();
  const now = useMinuteClock();
  const criticals = useLiveRead(
    `criticals:${patient.mrn}`,
    () => loadOpenCriticals({ mrn: patient.mrn }),
    ["lab_results", "radiology_orders", "critical_result_acks"],
  );
  const tasks = buildTasks({
    meds: meds.rows ?? [],
    repeats: doses.error ? null : doses.rows,
    alerts: alerts.rows ?? [],
    labs: labs.rows ?? [],
    imaging: imaging.rows ?? [],
    criticals: criticals.data ?? [],
    now,
    discharged: dischargedAt !== null,
  });
  const failed = [labs, meds, doses, alerts, imaging].some((s) => s.error);
  const suggestion = dischargedAt === null ? cds.rows?.[0] : undefined;
  return (
    <Card title="Tasks due">
      {failed && (
        <p className={cn("px-2 pt-1 text-xs", warningText)}>
          Some orders could not be read; this list may be incomplete.
        </p>
      )}
      {criticals.error && (
        <p role="alert" className={cn("px-3 pt-2 text-xs", warningText)}>
          Critical results could not be read; one may be waiting to be acknowledged.
        </p>
      )}
      {!ready || (!criticals.data && !criticals.error) ? (
        <div className="p-3">
          <CardSkeleton lines={2} />
        </div>
      ) : tasks.length === 0 && !suggestion ? (
        !failed &&
        !criticals.error && (
          <EmptyLine>Nothing due in the next 4 hours and no order is waiting.</EmptyLine>
        )
      ) : (
        <ul className="divide-y divide-line text-sm" data-testid="tasks-due">
          {suggestion && (
            <li>
              <button
                type="button"
                onClick={openProtocol}
                className="block w-full px-2 py-1 text-left cursor-pointer hover:bg-surface-3"
              >
                <span className="font-semibold">Review suggested order set</span>
                <span className="block text-xs">{suggestion.label.replace(/^[^\p{L}]+/u, "")}</span>
              </button>
            </li>
          )}
          {tasks.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => goTo(t.anchor)}
                className="flex w-full justify-between gap-2 px-2 py-1 text-left cursor-pointer hover:bg-surface-3"
              >
                <span className="min-w-0">
                  <span className={t.urgent ? criticalText : "font-semibold"}>{t.title}</span>
                  <span className="block text-xs text-ink-3">{t.detail}</span>
                </span>
                {t.due !== null && (
                  <span className="shrink-0 text-xs">
                    {t.due < now ? "Was due" : "Due"} {formatCellTime(t.due, now)}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Allergy and interaction alerts of the admission, the undecided ones first. */
export function AlertsCard() {
  const { alerts } = useChart();
  return (
    <Card title="Safety alerts">
      <DataGate data={alerts} what="Safety alerts" empty="No safety alert during this admission.">
        {(rows) => {
          const open = rows.filter((a) => a.status === "Pending Review");
          const decided = rows.filter((a) => a.status !== "Pending Review");
          return (
            <ul className="divide-y divide-line text-sm" data-testid="summary-alerts">
              {open.length === 0 && <li className="px-2 py-1 text-ink-3">None awaiting review.</li>}
              {[...open, ...decided].map((a) => (
                <li
                  key={a.id}
                  className={cn("px-2 py-1", a.status === "Pending Review" && "bg-critical-soft")}
                >
                  <div className="flex flex-wrap justify-between gap-x-2">
                    <span className="font-semibold">
                      {[a.drug, a.drug_b ?? a.allergy_name].filter(Boolean).join(" and ") || a.kind}
                    </span>
                    <span
                      className={cn(
                        "text-xs",
                        a.status === "Pending Review" ? criticalText : "text-ink-3",
                      )}
                    >
                      {a.status === "Pending Review" ? "Awaiting review" : a.status}
                    </span>
                  </div>
                  <p className="text-xs">{alertReason(a)}</p>
                  {a.decided_by && (
                    <p className="text-2xs text-ink-3">
                      {a.status} by {a.decided_by}, {formatDateTime(a.decided_at)}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          );
        }}
      </DataGate>
    </Card>
  );
}

export function CareGapsCard() {
  return (
    <Card title="Care gaps" actions={<OpenLink to="health-management" label="Health management" />}>
      <CareGapsList />
    </Card>
  );
}
