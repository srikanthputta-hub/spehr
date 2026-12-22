/**
 * Client-side Safety Alerts watcher.
 *
 * Wires two trigger sources into the runtime safety-alerts engine:
 *   • realtime INSERT on `medication_orders`   → Rules 1 & 2
 *   • realtime INSERT on `conditions`          → Rules 3, 4 & 5 (high acuity, sepsis, stroke warning signs)
 *   • window `nlp:approved` event              → Rules 3, 4 & 5
 *
 * Mounted once from `src/routes/__root.tsx`.
 */

import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import {
  ensureValueSetsLoaded,
  runConditionRules,
  runMedicationOrderRules,
  runNlpApprovalRules,
} from "@/lib/safety-alerts-engine";
import { processCdsForMrn } from "@/hooks/useCdsSuggestionsWatcher";

const conditionTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function useSafetyAlertsWatcher() {
  useEffect(() => {
    let cancelled = false;
    void ensureValueSetsLoaded().catch(() => {});

    const channel = supabase
      .channel("safety-alerts-watcher")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "medication_orders" },
        (payload) => {
          if (cancelled) return;
          const rec = (payload?.new ?? {}) as Partial<
            Database["public"]["Tables"]["medication_orders"]["Row"]
          >;
          if (!rec.patient_mrn) return;
          void runMedicationOrderRules({
            mrn: rec.patient_mrn,
            rxnorm_code: rec.rxnorm_code,
            rxnorm_display: rec.rxnorm_display,
            medication_name: rec.medication_name,
            drug_name: rec.drug_name,
            medication_order_id: rec.id,
            status: rec.status,
          }).catch((e) => console.warn("[safety-alerts] med rule failed", e));
        },
      )
      // A patient's conditions are recorded in a burst, so evaluate once, shortly after the last one.
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "conditions" },
        (payload) => {
          if (cancelled) return;
          const mrn = String((payload?.new as { mrn?: string } | undefined)?.mrn ?? "").trim();
          if (!mrn) return;
          const pending = conditionTimers.get(mrn);
          if (pending) clearTimeout(pending);
          conditionTimers.set(
            mrn,
            setTimeout(() => {
              conditionTimers.delete(mrn);
              void runConditionRules(mrn).catch((e) =>
                console.warn("[safety-alerts] condition rule failed", e),
              );
              void processCdsForMrn(mrn).catch((e) =>
                console.warn("[cds] condition trigger failed", e),
              );
            }, 4000),
          );
        },
      )
      .subscribe();

    const onApproved = async (e: Event) => {
      const mrn = (e as CustomEvent).detail?.mrn;
      if (!mrn) return;
      try {
        const { data } = await supabase
          .from("nlp_audit_logs")
          .select("patient_mrn, standardized_output, status")
          .eq("patient_mrn", mrn)
          .eq("status", "approved")
          .order("updated_at", { ascending: false })
          .limit(5);
        for (const row of data ?? []) {
          await runNlpApprovalRules(row);
        }
      } catch (err) {
        console.warn("[safety-alerts] nlp rule failed", err);
      }
    };
    window.addEventListener("nlp:approved", onApproved as EventListener);

    return () => {
      cancelled = true;
      for (const t of conditionTimers.values()) clearTimeout(t);
      conditionTimers.clear();
      supabase.removeChannel(channel);
      window.removeEventListener("nlp:approved", onApproved as EventListener);
    };
  }, []);
}
