import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { OrderSafetyPanel } from "@/components/patient/OrderSafetyPanel";
import type { OrderSafety } from "@/hooks/useOrderSafety";
import { supabase } from "@/integrations/supabase/client";
import { dataOrderSetsFrom } from "@/lib/cds-order-sets";
import { drugDefaults } from "@/lib/drug-defaults";
import { useActiveStaff } from "@/lib/facility-context";
import {
  imagingExamFor,
  placeImagingOrder,
  placeLabOrder,
  placeMedicationOrder,
  type OrderPatient,
} from "@/lib/order-placement";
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

  const placeOne = async (o: OrderSetItem, i: number): Promise<boolean> => {
    if (o.kind === "lab")
      return placeLabOrder(patient, { name: o.display, loinc: o.code }, md.name);
    if (o.kind === "imaging") {
      const exam = imagingExamFor(o.code, o.display);
      if (!exam) throw new Error("not an exam this hospital's imaging queue offers");
      const indication = patient.indication || suggestion.trigger_display || suggestion.label;
      return !!(await placeImagingOrder(patient, exam, { indication, clinician: md.name }));
    }
    const name = drugNameOf(o);
    const d = drugDefaults(name);
    return placeMedicationOrder(
      patient,
      {
        name,
        code: o.code,
        codeDisplay: name,
        codingSource: "order-set",
        dose: o.dose ?? d.dose,
        route: o.route ?? d.route,
        frequency: o.frequency ?? d.frequency,
      },
      {
        clinician: md.name,
        status: "Ordered",
        orderedBy: "Human",
        alerts: safety[i]?.alerts ?? [],
        overrideReason: reasons[i],
      },
    );
  };

  const orderSelected = async () => {
    if (lock.current || !coded || picked.length === 0 || blocked) return;
    lock.current = true;
    setBusy(true);
    const ordered: string[] = [];
    const tasks: string[] = [];
    const failed: string[] = [];
    for (const i of picked) {
      const line = suggestion.items[i];
      const orders = ordersForLine(line, coded);
      try {
        let all = true;
        for (const o of orders) all = (await placeOne(o, i)) && all;
        if (!all) continue;
        (orders.length ? ordered : tasks).push(line);
        setDone((d) => ({ ...d, [i]: true }));
      } catch (e) {
        failed.push(`${line}: ${e instanceof Error ? e.message : "could not be ordered"}`);
      }
    }
    if (ordered.length + tasks.length > 0) {
      await supabase.from("auto_doc_logs").insert({
        mrn: patient.mrn,
        stage: "cds-order-set",
        level: "info",
        message: `${suggestion.label}: ${ordered.length} ordered, ${tasks.length} care task(s) noted by ${md.name}`,
        meta: { suggestion_id: suggestion.suggestion_id, ordered, tasks, by: md.name },
        created_by_type: "human",
      });
      toast.success(
        [
          ordered.length && `${ordered.length} ordered`,
          tasks.length && `${tasks.length} care task(s) noted`,
        ]
          .filter(Boolean)
          .join(", "),
      );
    }
    if (failed.length)
      toast.error("Some items were not ordered", { description: failed.join("; ") });
    lock.current = false;
    setBusy(false);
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
