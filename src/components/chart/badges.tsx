import { StatusBadge, type StatusBadgeProps } from "@/components/common/StatusBadge";
import {
  isCriticalFlag,
  RESULT_FLAG_TEXT,
  type ParsedResult,
  type ResultFlag,
} from "@/components/chart/logic/results";
import { orderState, orderStatusText } from "@/components/chart/logic/mar";
import { criticalText, warningText } from "@/components/chart/styles";
import type { MedOrderRow } from "@/components/chart/types";
import { cn } from "@/lib/utils";

export function LabStatusBadge({ status }: { status: string | null }) {
  const s = (status ?? "").toLowerCase();
  const badgeStatus: StatusBadgeProps["status"] = /^(resulted|reported|completed|final)$/.test(s)
    ? "success"
    : s.includes("process") || s.includes("progress")
      ? "info"
      : "neutral";
  return <StatusBadge status={badgeStatus} label={status ?? "—"} />;
}

/** What is wrong or waiting stands out; an order running as intended is plain text. */
export function MedStatusBadge({
  order,
}: {
  order: Pick<MedOrderRow, "status" | "stopped_at" | "stopped_by">;
}) {
  const state = orderState(order);
  const tone =
    state === "held" || state === "rejected" ? "critical" : state === "awaiting" ? "warning" : null;
  return tone ? (
    <StatusBadge status={tone} label={orderStatusText(order)} className="shrink-0" />
  ) : (
    <span className="shrink-0 text-xs text-ink-2">{orderStatusText(order)}</span>
  );
}

export function RadStatusBadge({ status }: { status: string | null }) {
  const s = (status ?? "").toLowerCase();
  const badgeStatus: StatusBadgeProps["status"] = /^(resulted|reported|completed|final)$/.test(s)
    ? "success"
    : s.includes("progress") || s.includes("read")
      ? "info"
      : "warning";
  return <StatusBadge status={badgeStatus} label={status ?? "—"} />;
}

/** H, L or CRITICAL beside a result, in words. Nothing for a normal one. */
export function FlagText({ flag }: { flag: ResultFlag | null }) {
  if (!flag) return null;
  return isCriticalFlag(flag) ? (
    <span className="rounded-sm bg-destructive px-1 py-px text-2xs font-bold text-destructive-foreground">
      {RESULT_FLAG_TEXT[flag]}
    </span>
  ) : (
    <span className={cn("text-xs", warningText)}>{RESULT_FLAG_TEXT[flag]}</span>
  );
}

/** Value, unit and flag of one result. */
export function ResultValue({ result }: { result: ParsedResult }) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
      <span
        className={cn(
          result.value !== null && "tabular-nums",
          isCriticalFlag(result.flag) ? criticalText : result.flag ? warningText : "",
        )}
      >
        {result.text}
      </span>
      {result.unit && <span className="text-2xs text-muted-foreground">{result.unit}</span>}
      <FlagText flag={result.flag} />
    </span>
  );
}

export const refText = (r: ParsedResult) =>
  r.ref ? `Ref ${r.ref}${r.unit ? ` ${r.unit}` : ""}` : "No reference range";
