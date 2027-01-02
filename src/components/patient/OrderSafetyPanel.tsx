import { AlertOctagon } from "lucide-react";
import type { FireInput } from "@/lib/safety-alerts-engine";

export type OrderSafety = { state: "checking" | "checked" | "failed"; alerts: FireInput[] };

/** The interruptive alert at drug selection, and the reason needed to order past it. */
export function OrderSafetyPanel({
  safety,
  reason,
  onReason,
}: {
  safety: OrderSafety;
  reason: string;
  onReason: (v: string) => void;
}) {
  if (safety.state === "checking")
    return (
      <p className="text-[11px] text-muted-foreground">Checking allergies and interactions…</p>
    );
  if (safety.state === "failed")
    return (
      <p
        role="alert"
        className="rounded-md border border-warning/50 bg-warning-soft px-2 py-1.5 text-[11px] text-foreground"
      >
        The allergy and interaction check could not run. Check the chart yourself; a conflicting
        order will still be held for review.
      </p>
    );
  if (safety.alerts.length === 0) return null;
  return (
    <div
      role="alert"
      className="space-y-1.5 rounded-md border-2 border-critical bg-critical-soft p-2"
    >
      {safety.alerts.map((a) => (
        <div
          key={a.ruleKey}
          className="flex items-start gap-1.5 text-[max(0.75rem,11px)] text-foreground"
        >
          <AlertOctagon className="mt-0.5 h-3.5 w-3.5 flex-none text-critical" />
          <span>
            <b className="uppercase">Stop · {a.kind}</b> {a.message}
            {a.drug_b ? ` (with ${a.drug_b})` : ""}
          </span>
        </div>
      ))}
      <input
        value={reason}
        onChange={(e) => onReason(e.target.value)}
        aria-label="Override reason"
        placeholder="Reason to order anyway (required)"
        className="h-8 w-full rounded-md border border-critical/50 bg-background text-foreground px-2 text-[max(0.75rem,11px)]"
      />
    </div>
  );
}
