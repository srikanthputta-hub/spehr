import { inputCls } from "@/components/orders/fields";
import { alertText } from "@/lib/order-basket";
import type { FireInput } from "@/lib/safety-alerts-engine";

export type OrderSafety = { state: "checking" | "checked" | "failed"; alerts: FireInput[] };

const KIND: Record<FireInput["kind"], string> = {
  "Drug-Allergy": "allergy",
  "Drug-Drug": "interaction",
  "Clinical-Acuity": "clinical risk",
};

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
    return <p className="text-xs text-ink-3">Checking allergies and interactions…</p>;
  if (safety.state === "failed")
    return (
      <p role="alert" className="border-l-[3px] border-l-warning px-2 text-sm text-ink">
        The allergy and interaction check could not run. Check the chart yourself; a conflicting
        order will still be held for review.
      </p>
    );
  if (safety.alerts.length === 0) return null;
  return (
    <div
      role="alert"
      className="space-y-1 border-l-[3px] border-l-critical bg-critical-soft px-2 py-1 text-sm text-ink"
    >
      {safety.alerts.map((a) => (
        <p key={a.ruleKey}>
          <strong className="text-critical">Stop: {KIND[a.kind]}.</strong> {alertText(a.message)}
          {a.drug_b ? ` (with ${a.drug_b})` : ""}
        </p>
      ))}
      <input
        value={reason}
        onChange={(e) => onReason(e.target.value)}
        aria-label="Override reason"
        placeholder="Reason to order anyway (required)"
        className={inputCls}
      />
    </div>
  );
}
