import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { getBasket } from "@/components/orders/basket-store";
import { addToBasket, tellAdded } from "@/components/orders/OrderBasket";
import { OrdersDialog } from "@/components/patient/OrdersDialog";
import { OrderSafetyPanel, type OrderSafety } from "@/components/patient/OrderSafetyPanel";
import { supabase } from "@/integrations/supabase/client";
import { dataOrderSetsFrom } from "@/lib/cds-order-sets";
import { useActiveStaff } from "@/lib/facility-context";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { itemFromOrderSet, type SignResult } from "@/lib/order-basket";
import { alertWarning } from "@/lib/order-chart";
import type { OrderPatient } from "@/lib/order-placement";
import { drugNameOf, ordersForLine } from "@/lib/order-set-lines";
import { previewMedicationOrder } from "@/lib/safety-alerts-engine";
import { usesOfType } from "@/lib/value-set-uses";
import type { OrderSetItem } from "../../../supabase/functions/_shared/value-set-uses";

export type CdsSuggestionRow = {
  id: string;
  mrn: string;
  suggestion_id: string;
  label: string;
  severity: string;
  items: string[];
  trigger_code: string | null;
  trigger_display: string | null;
  fired_at: string | null;
  dismissed: boolean;
};

const DISMISS_REASONS = [
  "Not clinically indicated",
  "Already ordered or done",
  "Contraindicated for this patient",
  "Goals of care",
];

export function CdsProtocolModal({
  suggestion,
  patient,
  onDismissed,
  onClose,
}: {
  suggestion: CdsSuggestionRow;
  patient: OrderPatient;
  onDismissed: () => void;
  onClose: () => void;
}) {
  const md = useActiveStaff("MD");
  const [checked, setChecked] = useState<Record<number, boolean>>({});
  const [done, setDone] = useState<Record<number, boolean>>({});
  const [coded, setCoded] = useState<OrderSetItem[] | null>(null);
  const [safety, setSafety] = useState<Record<number, OrderSafety>>({});
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [dismissing, setDismissing] = useState(false);
  const [dismissReason, setDismissReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [basketOpen, setBasketOpen] = useState(false);
  const automationEnabled = useAutomationEnabled();
  const lock = useRef(false);

  // The set's coded items, and the safety check of every drug in it, before anything is ticked.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const uses = await usesOfType("order_set_suggestion", []).catch(() => []);
      const items = dataOrderSetsFrom(uses).get(suggestion.suggestion_id)?.codedItems ?? [];
      if (cancelled) return;
      setCoded(items);
      suggestion.items.forEach((line, i) => {
        const med = ordersForLine(line, items).find((o) => o.kind === "med");
        if (!med) return;
        setSafety((s) => ({ ...s, [i]: { state: "checking", alerts: [] } }));
        previewMedicationOrder({ mrn: patient.mrn, code: med.code, name: drugNameOf(med) })
          .then((alerts): OrderSafety => ({ state: "checked", alerts }))
          .catch((): OrderSafety => ({ state: "failed", alerts: [] }))
          .then((r) => !cancelled && setSafety((s) => ({ ...s, [i]: r })));
      });
    })();
    return () => {
      cancelled = true;
    };
    // The items of a suggestion never change while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestion.id, patient.mrn]);

  const picked = suggestion.items.map((_, i) => i).filter((i) => checked[i] && !done[i]);
  const blocked = picked.some(
    (i) =>
      safety[i]?.state === "checking" ||
      ((safety[i]?.alerts.length ?? 0) > 0 && !(reasons[i] ?? "").trim()),
  );

  const refOf = (i: number) => `${suggestion.id}#${i}`;

  const log = async (ordered: string[], tasks: string[]) => {
    await supabase.from("auto_doc_logs").insert({
      mrn: patient.mrn,
      stage: "cds-order-set",
      level: "info",
      message: `${suggestion.label}: ${ordered.length} ordered, ${tasks.length} care task(s) noted by ${md.name}`,
      meta: { suggestion_id: suggestion.suggestion_id, ordered, tasks, by: md.name },
      created_by_type: "human",
    });
  };

  /** The ticked orders go to the basket, with any reason already given here, and are signed from there. */
  const orderSelected = async () => {
    if (lock.current || !coded || picked.length === 0 || blocked) return;
    lock.current = true;
    setBusy(true);
    try {
      const tasks: number[] = [];
      const unavailable: string[] = [];
      const lines = picked.flatMap((i) => {
        const orders = ordersForLine(suggestion.items[i], coded);
        if (orders.length === 0) tasks.push(i);
        return orders.flatMap((o) => {
          const made = itemFromOrderSet(o);
          if (!made) {
            unavailable.push(o.display);
            return [];
          }
          const reason = (reasons[i] ?? "").trim();
          return {
            ...made,
            group: suggestion.label,
            ref: refOf(i),
            ...(o.kind === "med" && reason
              ? {
                  override: {
                    reason,
                    ids: (safety[i]?.alerts ?? []).map((a) => alertWarning(a).id),
                  },
                }
              : {}),
          };
        });
      });
      if (tasks.length > 0) {
        setDone((d) => ({ ...d, ...Object.fromEntries(tasks.map((i) => [i, true])) }));
        toast.success(`${tasks.length} care task(s) noted`);
        void log(
          [],
          tasks.map((i) => suggestion.items[i]),
        );
      }
      if (unavailable.length > 0)
        toast.error("Not an exam this hospital's imaging queue offers", {
          description: unavailable.join(", "),
        });
      if (lines.length > 0) {
        const reason = patient.indication || suggestion.trigger_display || suggestion.label;
        tellAdded(await addToBasket({ ...patient, indication: reason }, lines));
        if (getBasket(patient.mrn).lines.length > 0) setBasketOpen(true);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  /** A line of the set is done once something it ordered is signed and nothing it ordered is left. */
  const onSigned = (results: SignResult[]) => {
    const left = new Set(getBasket(patient.mrn).lines.map((l) => l.ref));
    const signed = suggestion.items
      .map((_, i) => i)
      .filter(
        (i) =>
          !left.has(refOf(i)) && results.some((r) => r.ref === refOf(i) && r.outcome !== "failed"),
      );
    if (signed.length === 0) return;
    setDone((d) => ({ ...d, ...Object.fromEntries(signed.map((i) => [i, true])) }));
    void log(
      signed.map((i) => suggestion.items[i]),
      [],
    );
  };

  const dismiss = async () => {
    const reason = dismissReason.trim();
    if (!reason || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      // The reason first: a protocol is never dismissed without its record.
      const { error } = await supabase.from("cds_overrides").insert({
        mrn: patient.mrn,
        alert_type: "Order set dismissed",
        severity: suggestion.severity,
        drug_name: suggestion.label,
        condition_name: suggestion.trigger_display,
        condition_snomed: suggestion.trigger_code,
        reason,
        physician_name: md.name,
        decision: "Dismissed",
        patient_name: patient.name,
        facility_name: patient.facility,
      });
      if (error) throw error;
      const { error: upErr } = await supabase
        .from("cds_suggestions")
        .update({ dismissed: true })
        .eq("id", suggestion.id);
      if (upErr) throw upErr;
      onDismissed();
    } catch (e) {
      toast.error("Could not dismiss the protocol", {
        description: e instanceof Error ? e.message : (e as { message?: string })?.message,
      });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const btn = "rounded px-3 h-8 text-[11.5px] font-semibold disabled:opacity-50";
  if (basketOpen)
    return (
      <OrdersDialog
        patient={patient}
        automationEnabled={automationEnabled}
        onSigned={onSigned}
        onClose={() => setBasketOpen(false)}
      />
    );
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4">
      <div
        role="dialog"
        aria-label={suggestion.label}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-lg bg-white shadow-2xl border-t-4 border-red-500"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
          <h3 className="text-[13px] font-bold text-slate-800">{suggestion.label}</h3>
          <button
            onClick={onClose}
            aria-label="Close dialog"
            className="text-slate-400 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-4 py-3 space-y-3">
          {suggestion.trigger_display && (
            <p className="text-[12px] text-slate-600">
              <span className="font-semibold">Triggered by:</span> {suggestion.trigger_display}
              {suggestion.trigger_code ? ` (${suggestion.trigger_code})` : ""}
            </p>
          )}
          <ul className="space-y-1.5">
            {suggestion.items.map((it, i) => (
              <li key={i} className="text-[12.5px] text-slate-800">
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={!!checked[i]}
                    disabled={done[i] || busy}
                    onChange={(e) => setChecked((c) => ({ ...c, [i]: e.target.checked }))}
                    className="mt-0.5"
                  />
                  <span>
                    {it}
                    {coded && ordersForLine(it, coded).length === 0 && (
                      <span className="text-slate-500"> · care task</span>
                    )}
                    {done[i] && <span className="font-semibold text-emerald-700"> · done</span>}
                  </span>
                </label>
                {safety[i] && !done[i] && (
                  <div className="ml-6 mt-1">
                    <OrderSafetyPanel
                      safety={safety[i]}
                      reason={reasons[i] ?? ""}
                      onReason={(v) => setReasons((r) => ({ ...r, [i]: v }))}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
          {dismissing && (
            <label className="block text-[12px] text-slate-700">
              Why is this protocol not needed?
              <input
                autoFocus
                value={dismissReason}
                onChange={(e) => setDismissReason(e.target.value)}
                list="cds-dismiss-reasons"
                placeholder="Reason (required)"
                className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5"
              />
              <datalist id="cds-dismiss-reasons">
                {DISMISS_REASONS.map((r) => (
                  <option key={r} value={r} />
                ))}
              </datalist>
            </label>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-200 bg-slate-50">
          <button
            onClick={onClose}
            className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-100`}
          >
            Close
          </button>
          <button
            onClick={dismissing ? dismiss : () => setDismissing(true)}
            disabled={busy || (dismissing && !dismissReason.trim())}
            className={`${btn} border border-red-300 bg-white text-red-700 hover:bg-red-50`}
          >
            {dismissing ? "Confirm dismissal" : "Dismiss Protocol"}
          </button>
          <button
            onClick={orderSelected}
            disabled={busy || !coded || picked.length === 0 || blocked}
            className={`${btn} bg-blue-600 text-white hover:bg-blue-700`}
          >
            {busy ? "Working…" : `Order selected${picked.length ? ` (${picked.length})` : ""}`}
          </button>
        </div>
      </div>
    </div>
  );
}
