import { useEffect, useState } from "react";
import { previewMedicationOrder, type FireInput } from "@/lib/safety-alerts-engine";

export type OrderSafety = {
  state: "idle" | "checking" | "checked" | "failed";
  alerts: FireInput[];
};

const IDLE: OrderSafety = { state: "idle", alerts: [] };

/** Runs the Safety Alerts rules for a drug as it is chosen, before any order exists. */
export function useOrderSafety(
  mrn: string | null | undefined,
  name: string,
  code?: string | null,
): OrderSafety {
  const drug = name.trim();
  const key = mrn && drug.length >= 3 ? `${mrn}|${code ?? ""}|${drug}` : "";
  const [result, setResult] = useState<OrderSafety & { key: string }>({ ...IDLE, key: "" });
  useEffect(() => {
    if (!key || !mrn) return;
    let cancelled = false;
    const t = setTimeout(() => {
      previewMedicationOrder({ mrn, name: drug, code })
        .then((alerts) => !cancelled && setResult({ key, state: "checked", alerts }))
        .catch((e) => {
          console.warn("[order-safety] check failed", e);
          if (!cancelled) setResult({ key, state: "failed", alerts: [] });
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [key, mrn, drug, code]);
  if (!key) return IDLE;
  // A result for the previous drug never counts for this one.
  return result.key === key ? result : { state: "checking", alerts: [] };
}
