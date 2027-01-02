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
import { sentence } from "@/components/chart/patient-fields";
import { cn } from "@/lib/utils";

const oneLine = "whitespace-nowrap";

export function LabStatusBadge({ status }: { status: string | null }) {
  const s = (status ?? "").toLowerCase();
  const badgeStatus: StatusBadgeProps["status"] = /^(resulted|reported|completed|final)$/.test(s)
    ? "success"
    : s.includes("process") || s.includes("progress")
      ? "info"
      : "neutral";
  return <StatusBadge status={badgeStatus} label={sentence(status) || "—"} className={oneLine} />;
}

export function MedStatusBadge({
  order,
}: {
  order: Pick<MedOrderRow, "status" | "stopped_at" | "stopped_by">;
}) {
  const state = orderState(order);
  const tone: StatusBadgeProps["status"] =
    state === "active"
      ? "success"
      : state === "held" || state === "rejected"
        ? "critical"
        : state === "awaiting"
          ? "warning"
          : "neutral";
  return <StatusBadge status={tone} label={orderStatusText(order)} className={oneLine} />;
}

export function RadStatusBadge({ status }: { status: string | null }) {
  const s = (status ?? "").toLowerCase();
  const badgeStatus: StatusBadgeProps["status"] = /^(resulted|reported|completed|final)$/.test(s)
    ? "success"
    : s === "ordered" || s.includes("progress") || s.includes("read")
      ? "info"
      : "warning";
  return <StatusBadge status={badgeStatus} label={sentence(status) || "—"} className={oneLine} />;
}

/** H, L or CRITICAL beside a result, in words. Nothing for a normal one. */
export function FlagText({ flag }: { flag: ResultFlag | null }) {
  if (!flag) return null;
  return isCriticalFlag(flag) ? (
    <span className="whitespace-nowrap rounded-sm bg-critical px-1 py-px text-[11px] font-bold text-destructive-foreground print:border print:border-black print:text-black">
      {RESULT_FLAG_TEXT[flag]}
    </span>
  ) : (
    <span className={cn("text-[max(0.75rem,11px)]", warningText)}>{RESULT_FLAG_TEXT[flag]}</span>
  );
}

/** Value, unit and flag of one result. */
export function ResultValue({ result }: { result: ParsedResult }) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
      <span
        className={cn(
          result.value !== null && "font-mono tabular-nums",
          isCriticalFlag(result.flag) ? criticalText : result.flag ? warningText : "",
        )}
      >
        {result.text}
      </span>
      {result.unit && <span className="text-[11px] text-muted-foreground">{result.unit}</span>}
      <FlagText flag={result.flag} />
    </span>
  );
}

export const refText = (r: ParsedResult) =>
  r.ref ? `Ref ${r.ref}${r.unit ? ` ${r.unit}` : ""}` : "No reference range";
