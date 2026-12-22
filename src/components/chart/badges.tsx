import { CheckCircle2 } from "lucide-react";
import { StatusBadge, type StatusBadgeProps } from "@/components/common/StatusBadge";

// ============= badges ==================================================
export function LabStatusBadge({ status }: { status: string | null }) {
  const s = (status ?? "").toLowerCase();
  const badgeStatus: StatusBadgeProps["status"] =
    s === "resulted" || s === "reported" || s === "completed"
      ? "success"
      : s.includes("processing")
        ? "info"
        : "neutral";
  return <StatusBadge status={badgeStatus} label={status ?? "—"} />;
}
export function MedStatusBadge({ status }: { status: string | null }) {
  const s = (status ?? "").toLowerCase();
  if (s === "administered") {
    return (
      <StatusBadge
        status="success"
        icon={<CheckCircle2 className="h-3 w-3" />}
        label="Administered"
      />
    );
  }
  if (s.includes("approved")) {
    return <StatusBadge status="warning" label="⚠ Approved" />;
  }
  if (s.includes("pending")) {
    return <StatusBadge status="neutral" label={`⚠ ${status}`} />;
  }
  return <StatusBadge status="neutral" label={status ?? "—"} />;
}

export function ResultValueCell({ value }: { value: string | null }) {
  if (!value) return <span className="text-slate-400">—</span>;
  if (/\[CRITICAL[^\]]*\]/i.test(value)) {
    const parts = value.split(/(\[CRITICAL[^\]]*\])/i);
    return (
      <span className="font-mono text-[11.5px]">
        {parts.map((p, i) =>
          /\[CRITICAL/i.test(p) ? (
            <span key={i} className="font-extrabold text-critical animate-pulse">
              {p}
            </span>
          ) : (
            <span key={i}>{p}</span>
          ),
        )}
      </span>
    );
  }
  return <span className="font-mono text-[11.5px]">{value}</span>;
}

export function RadStatusBadge({ status }: { status: string | null }) {
  const s = (status ?? "").toLowerCase();
  const badgeStatus: StatusBadgeProps["status"] =
    s === "resulted" || s === "reported" || s === "completed" || s === "final"
      ? "success"
      : s === "in-progress" || s.includes("progress") || s.includes("read")
        ? "info"
        : "warning";
  return <StatusBadge status={badgeStatus} label={status ?? "—"} />;
}
