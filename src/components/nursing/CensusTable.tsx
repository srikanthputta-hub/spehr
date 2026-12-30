import type { ReactNode } from "react";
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
import type { CodeStatusInfo } from "@/lib/code-status";
import { cn } from "@/lib/utils";
import type { VitalKey, VitalsReading } from "@/lib/vitals";

export interface CensusRow {
  mrn: string;
  /** "Anderson, Julia". */
  name: string;
  ageSex: string;
  bed: string | null;
  code: CodeStatusInfo;
  allergies: AllergyStatus;
  diagnosis: string;
  /** The presenting complaint, when it says something the diagnosis does not. */
  complaint: string | null;
  admittedAt: string | null;
  reading: VitalsReading | null;
  /** Worst first. */
  alerts: { label: string; severity: AlertSeverity }[];
  /** What is due, already worded; null for nothing. */
  due: ReactNode;
}

const VITALS: [VitalKey, string, string][] = [
  ["hr", "HR", "w-[56px]"],
  ["bp", "BP", "w-[80px]"],
  ["rr", "RR", "w-[48px]"],
  ["spo2", "SpO₂ %", "w-[62px]"],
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

/** The unit census: one patient a row in bed order, one column for each vital sign. A click or Enter opens the chart. */
export function CensusTable({
  rows,
  alertsComplete,
  now,
  onDischarge,
  empty,
}: {
  rows: CensusRow[];
  /** False while something an alert depends on has not been read. */
  alertsComplete: boolean;
  now: number;
  /** Props of the discharge item for one patient, from the role's permissions. */
  onDischarge: (mrn: string) => { onClick?: () => void; disabled?: boolean; title?: string };
  /** Shown instead of rows: loading, an error, or no patients. */
  empty?: ReactNode;
}) {
  const navigate = useNavigate();
  const open = (mrn: string) => navigate({ to: "/patient/$mrn", params: { mrn } }).catch(() => {});
  return (
    <table
      aria-label="Unit census"
      className="w-full min-w-[1080px] table-fixed border-separate border-spacing-0 bg-surface text-sm tabular-nums"
    >
      <thead>
        <tr>
          <th className={cn(TH, "w-[54px]")}>Bed</th>
          <th className={cn(TH, "w-[176px]")}>Patient</th>
          <th className={cn(TH, "w-[144px]")}>Code, allergies</th>
          <th className={TH}>Diagnosis</th>
          <th className={cn(TH, "w-[48px]")}>LOS</th>
          {VITALS.map(([k, label, width]) => (
            <th key={k} className={cn(TH, width, "text-right")}>
              {label}
            </th>
          ))}
          <th className={cn(TH, "w-[54px]")}>Taken</th>
          <th className={cn(TH, "w-[150px]")}>Alerts</th>
          <th className={cn(TH, "w-[96px]")}>Due</th>
          <th className={cn(TH, "w-9")}>
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {empty ? (
          <tr>
            <td colSpan={14} className="p-3">
              {empty}
            </td>
          </tr>
        ) : (
          rows.map((r) => {
            const critical = r.alerts[0]?.severity === "critical";
            const discharge = onDischarge(r.mrn);
            return (
              <tr
                key={r.mrn}
                onClick={(e) => {
                  if (!(e.target as HTMLElement).closest("a, button, [role=menuitem]")) open(r.mrn);
                }}
                className="cursor-pointer hover:bg-teal-soft"
              >
                <td
                  className={cn(
                    TD,
                    "whitespace-nowrap font-semibold",
                    critical && "border-l-[3px] border-l-critical pl-[5px]",
                  )}
                >
                  {r.bed?.trim() || "—"}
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
                <td className={TD}>
                  <span className="block truncate" title={r.diagnosis}>
                    {r.diagnosis}
                  </span>
                  {r.complaint && (
                    <span className="block truncate text-xs text-ink-2" title={r.complaint}>
                      {r.complaint}
                    </span>
                  )}
                </td>
                <td
                  className={cn(TD, "whitespace-nowrap text-ink-2")}
                  title={`Admitted ${formatDateTime(r.admittedAt)}`}
                >
                  {formatElapsed(r.admittedAt, now)}
                </td>
                {VITALS.map(([k]) => (
                  <td key={k} className={cn(TD, "whitespace-nowrap text-right")}>
                    <VitalSign reading={r.reading} vital={k} unit={false} short />
                  </td>
                ))}
                <td className={cn(TD, "whitespace-nowrap text-ink-2")}>
                  {r.reading ? formatCellTime(r.reading.at, now) : "—"}
                </td>
                <td className={cn(TD, "leading-4")}>
                  <Alerts alerts={r.alerts} complete={alertsComplete} />
                </td>
                <td className={cn(TD, "truncate text-ink-2")} data-testid="nursing-task-cell">
                  {r.due}
                </td>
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
              </tr>
            );
          })
        )}
      </tbody>
    </table>
  );
}
