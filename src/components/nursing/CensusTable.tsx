import type { KeyboardEvent, ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { VitalSign } from "@/components/patient/VitalSign";
import type { AlertSeverity } from "@/lib/clinical-alert";
import { formatCellTime, formatDateTime, formatElapsed } from "@/lib/format";
import type { AllergyStatus } from "@/lib/allergies";
import { NEW_HOURS, type ChartMarkers, type Marker } from "@/lib/chart-markers";
import type { CodeStatusInfo } from "@/lib/code-status";
import { cn } from "@/lib/utils";
import type { VitalKey, VitalsReading } from "@/lib/vitals";
import type { CriticalResult } from "@/lib/worklists";

export interface CensusRow {
  mrn: string;
  /** "Anderson, Julia". */
  name: string;
  ageSex: string;
  bed: string | null;
  code: CodeStatusInfo;
  allergies: AllergyStatus;
  diagnosis: string;
  /** The presenting complaint, when it says something the diagnosis does not. Shown on hover. */
  complaint: string | null;
  admittedAt: string | null;
  reading: VitalsReading | null;
  /** Worst first. */
  alerts: { label: string; severity: AlertSeverity }[];
  /** Null until they have been read. */
  markers: ChartMarkers | null;
  /** Critical results that nobody has acknowledged. */
  criticals: Pick<CriticalResult, "result_kind" | "test_name">[];
  /** What is due, already worded; null for nothing. Leave out for a list without the column. */
  due?: ReactNode;
}

const VITALS: [VitalKey, string, string][] = [
  ["hr", "HR", "w-[54px]"],
  ["bp", "BP", "w-[78px]"],
  ["rr", "RR", "w-[46px]"],
  ["spo2", "SpO₂ %", "w-[60px]"],
  ["temp", "Temp °F", "w-[66px]"],
];
const TH =
  "sticky top-0 z-[1] h-[26px] whitespace-nowrap border-b border-line-strong bg-surface-3 px-2 text-left text-xs font-semibold text-ink-2";
const TD = "h-10 border-b border-line px-2 py-0.5 align-middle";

/** What needs attention: the worst alert in words, how many more there are, all of them on hover. */
function Alerts({ alerts, complete }: { alerts: CensusRow["alerts"]; complete: boolean }) {
  if (alerts.length === 0)
    return (
      <span className="sr-only">{complete ? "No active alerts" : "Alerts not confirmed"}</span>
    );
  const [first, ...rest] = alerts;
  return (
    <span title={alerts.map((a) => a.label).join("\n")}>
      <span
        className={cn(
          rest.length ? "block truncate" : "line-clamp-2",
          first.severity === "critical"
            ? "font-bold text-critical"
            : first.severity === "warning"
              ? "font-semibold text-warning"
              : "text-ink-2",
        )}
      >
        {first.label}
      </span>
      {rest.length > 0 && (
        <span className="block truncate text-xs text-ink-2">
          {rest.length === 1 ? rest[0].label : `${rest[0].label}, +${rest.length - 1} more`}
        </span>
      )}
    </span>
  );
}

/**
 * What came in: how many are on the chart, bold when some are new, bold red when one is critical and nobody has
 * acknowledged it, empty when there is nothing. Under it, how many are still waited for.
 */
function Came({
  marker,
  criticals = [],
}: {
  marker: Marker | undefined;
  criticals?: CensusRow["criticals"];
}) {
  if (!marker)
    return (
      <span className="text-ink-3">
        …<span className="sr-only">not read yet</span>
      </span>
    );
  const { total, fresh, pending } = marker;
  return (
    <span
      title={
        [
          criticals.length &&
            `Critical, not acknowledged: ${criticals.map((c) => c.test_name ?? "Result").join(", ")}`,
          fresh.length && `Last ${NEW_HOURS} hours: ${fresh.join(", ")}`,
          total && `${total} on the chart`,
          pending.length && `Pending: ${pending.join(", ")}`,
        ]
          .filter(Boolean)
          .join("\n") || undefined
      }
    >
      {criticals.length > 0 ? (
        <span className="block whitespace-nowrap font-bold text-critical">
          {criticals.length} critical
        </span>
      ) : fresh.length > 0 ? (
        <span className="block whitespace-nowrap font-bold text-ink">{fresh.length} new</span>
      ) : (
        total > 0 && <span className="block text-ink-2">{total}</span>
      )}
      {pending.length > 0 && (
        <span className="block whitespace-nowrap text-xs text-ink-2">{pending.length} pending</span>
      )}
    </span>
  );
}

/**
 * The patients of a unit: one a row in bed order, with their vital signs, alerts and what is new on the chart. Without
 * `onSelect` a click opens the chart. With it a click or Enter selects the patient for the pane beside the list, and a
 * double click or the name opens the chart.
 */
export function CensusTable({
  label = "Unit census",
  rows,
  alertsComplete,
  now,
  vitals = true,
  selectedMrn,
  onSelect,
  onDischarge,
  empty,
}: {
  /** Accessible name. */
  label?: string;
  rows: CensusRow[];
  /** False while something an alert depends on has not been read. */
  alertsComplete: boolean;
  now: number;
  /** False to make room for the pane beside the list. */
  vitals?: boolean;
  selectedMrn?: string | null;
  onSelect?: (mrn: string) => void;
  /** Props of the discharge item for one patient, from the role's permissions. */
  onDischarge?: (mrn: string) => { onClick?: () => void; disabled?: boolean; title?: string };
  /** Shown instead of rows: loading, an error, or no patients. */
  empty?: ReactNode;
}) {
  const navigate = useNavigate();
  const open = (mrn: string) => navigate({ to: "/patient/$mrn", params: { mrn } }).catch(() => {});
  const withDue = rows.some((r) => r.due !== undefined);
  const columns = 8 + (vitals ? VITALS.length + 1 : 0) + (withDue ? 1 : 0) + (onDischarge ? 1 : 0);
  /** The one row Tab stops at. */
  const tabStop = rows.some((r) => r.mrn === selectedMrn) ? selectedMrn : rows[0]?.mrn;
  const onRowKeyDown = (e: KeyboardEvent<HTMLTableRowElement>, mrn: string) => {
    // Keys pressed on a link or button inside the row belong to it.
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onSelect?.(mrn);
      return;
    }
    const to =
      e.key === "ArrowDown"
        ? e.currentTarget.nextElementSibling
        : e.key === "ArrowUp"
          ? e.currentTarget.previousElementSibling
          : null;
    if (!to) return;
    e.preventDefault();
    (to as HTMLElement).focus();
  };
  return (
    <table
      aria-label={label}
      className={cn(
        "w-full table-fixed border-separate border-spacing-0 bg-surface text-sm tabular-nums",
        vitals ? "min-w-[1220px]" : "min-w-[770px]",
      )}
    >
      <thead>
        <tr>
          <th className={cn(TH, "w-[62px]")}>Bed, LOS</th>
          <th className={cn(TH, "w-[148px]")}>Patient</th>
          <th className={cn(TH, "w-[124px]")}>Code, allergies</th>
          <th className={TH}>Diagnosis</th>
          {vitals && (
            <>
              {VITALS.map(([k, name, width]) => (
                <th key={k} className={cn(TH, width, "text-right")}>
                  {name}
                </th>
              ))}
              <th className={cn(TH, "w-[50px]")}>Taken</th>
            </>
          )}
          <th className={cn(TH, "w-[126px]")}>Alerts</th>
          <th className={cn(TH, "w-[78px]")}>Results</th>
          <th className={cn(TH, "w-[78px]")}>Imaging</th>
          <th className={cn(TH, "w-[52px]")}>Notes</th>
          {withDue && <th className={cn(TH, "w-[72px]")}>Due</th>}
          {onDischarge && (
            <th className={cn(TH, "w-9")}>
              <span className="sr-only">Actions</span>
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {empty ? (
          <tr>
            <td colSpan={columns} className="p-3">
              {empty}
            </td>
          </tr>
        ) : (
          rows.map((r) => {
            const critical = r.alerts[0]?.severity === "critical";
            const discharge = onDischarge?.(r.mrn);
            const selected = r.mrn === selectedMrn;
            return (
              <tr
                key={r.mrn}
                onClick={(e) => {
                  if (!(e.target as HTMLElement).closest("a, button, [role=menuitem]"))
                    (onSelect ?? open)(r.mrn);
                }}
                {...(onSelect && {
                  onDoubleClick: () => open(r.mrn),
                  onKeyDown: (e: KeyboardEvent<HTMLTableRowElement>) => onRowKeyDown(e, r.mrn),
                  tabIndex: r.mrn === tabStop ? 0 : -1,
                  "aria-current": selected || undefined,
                })}
                className={cn("cursor-pointer hover:bg-teal-soft", selected && "bg-teal-soft")}
              >
                <td
                  className={cn(
                    TD,
                    "whitespace-nowrap font-semibold",
                    critical && "border-l-[3px] border-l-critical pl-[5px]",
                  )}
                >
                  {r.bed?.trim() || "—"}
                  <span
                    className="block text-xs font-normal text-ink-2"
                    title={`Admitted ${formatDateTime(r.admittedAt)}`}
                  >
                    {formatElapsed(r.admittedAt, now)}
                  </span>
                </td>
                <td className={TD}>
                  <Link
                    to="/patient/$mrn"
                    params={{ mrn: r.mrn }}
                    className="block truncate font-semibold text-ink hover:underline"
                    title={r.name}
                  >
                    {r.name}
                  </Link>
                  <span className="block truncate text-xs text-ink-2">
                    {r.ageSex} · {r.mrn}
                  </span>
                </td>
                <td className={TD}>
                  <span
                    className={cn(
                      "block truncate",
                      r.code.state === "limited"
                        ? "font-bold text-critical"
                        : r.code.state === "full"
                          ? "text-ink-2"
                          : "text-warning",
                    )}
                  >
                    {r.code.state === "missing"
                      ? "Code status not recorded"
                      : r.code.state === "unknown"
                        ? `Unclear: ${r.code.text}`
                        : r.code.text}
                  </span>
                  <span
                    title={r.allergies.text}
                    className={cn(
                      "block truncate text-xs",
                      r.allergies.state === "recorded"
                        ? "font-semibold text-critical"
                        : r.allergies.state === "unknown"
                          ? "text-warning"
                          : "text-ink-2",
                    )}
                  >
                    {r.allergies.state === "unknown"
                      ? `Allergies ${r.allergies.text.toLowerCase()}`
                      : r.allergies.text}
                  </span>
                </td>
                <td className={cn(TD, "leading-4")}>
                  <span
                    className="line-clamp-2 break-words"
                    title={[r.diagnosis, r.complaint && `Complaint: ${r.complaint}`]
                      .filter(Boolean)
                      .join("\n")}
                  >
                    {r.diagnosis}
                  </span>
                </td>
                {vitals && (
                  <>
                    {VITALS.map(([k]) => (
                      <td key={k} className={cn(TD, "whitespace-nowrap text-right")}>
                        <VitalSign reading={r.reading} vital={k} unit={false} short />
                      </td>
                    ))}
                    <td className={cn(TD, "whitespace-nowrap text-ink-2")}>
                      {r.reading ? formatCellTime(r.reading.at, now) : "—"}
                    </td>
                  </>
                )}
                <td className={cn(TD, "leading-4")}>
                  <Alerts alerts={r.alerts} complete={alertsComplete} />
                </td>
                <td className={cn(TD, "leading-4")}>
                  <Came
                    marker={r.markers?.results}
                    criticals={r.criticals.filter((c) => c.result_kind === "lab")}
                  />
                </td>
                <td className={cn(TD, "leading-4")}>
                  <Came
                    marker={r.markers?.imaging}
                    criticals={r.criticals.filter((c) => c.result_kind === "imaging")}
                  />
                </td>
                <td className={cn(TD, "leading-4")}>
                  <Came marker={r.markers?.notes} />
                </td>
                {withDue && (
                  <td className={cn(TD, "truncate text-ink-2")} data-testid="nursing-task-cell">
                    {r.due}
                  </td>
                )}
                {discharge && (
                  <td className={cn(TD, "px-0.5")}>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        aria-label={`Actions for ${r.name}`}
                        className="grid h-7 w-7 cursor-pointer place-items-center rounded-md text-ink-2 hover:bg-surface-4"
                      >
                        <MoreHorizontal className="h-4 w-4" aria-hidden />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => open(r.mrn)}>Open chart</DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={discharge.disabled}
                          title={discharge.title}
                          onSelect={() => discharge.onClick?.()}
                        >
                          Discharge…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </td>
                )}
              </tr>
            );
          })
        )}
      </tbody>
    </table>
  );
}
