import { useEffect, useMemo, useState } from "react";
import { ChevronDown, FlaskConical, Loader2, Plus } from "lucide-react";
import { useAutoApiEnabled } from "@/hooks/useAutomationEnabled";
import { InfoHint } from "@/components/ui/info-hint";
import { truncationNote, type OrderPanel } from "@/lib/order-panels";
import type { OrderPatient } from "@/lib/order-placement";
import { loadOrderPanels, panelLines } from "@/lib/order-search";
import { addToBasket, tellAdded } from "@/components/orders/OrderBasket";

/**
 * Value-set–driven physician order panel.
 * Lists the published LOINC sets that have an enabled `order_panel` use for "Physician Order Panels" (label,
 * category, order and member cap from the use), then every other published LOINC/Mixed set as before (or the
 * built-in panels when there is neither), and
 * one click adds the members to the order basket, pre-coded with their LOINC concept. At most the panel's member cap
 * is added, and members the patient already has an active order for are left out.
 */
export function OrderPanelPicker({ patient }: { patient: OrderPatient }) {
  const autoApi = useAutoApiEnabled();
  const [open, setOpen] = useState(false);
  const [sets, setSets] = useState<OrderPanel[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetched, setFetched] = useState(false);

  useEffect(() => {
    if (!open || fetched) return;
    setLoading(true);
    void loadOrderPanels().then((panels) => {
      setSets(panels);
      setLoading(false);
      setFetched(true);
    });
  }, [open, fetched]);

  const add = async (panel: OrderPanel) =>
    tellAdded(
      await addToBasket(
        patient,
        panelLines(panel).map((l) => ({ ...l, group: panel.label })),
      ),
    );

  const headerHint = useMemo(() => {
    if (loading) return "Loading order panels…";
    if (!fetched) return "Click to view order panels.";
    if (sets[0]?.source === "builtin")
      return `${sets.length} built-in panels. Panels published in the Value Set Library replace them.`;
    if (!autoApi) return "AUTO API engine OFF — published panels cannot be ordered.";
    return `${sets.length} published panel${sets.length === 1 ? "" : "s"} available.`;
  }, [autoApi, loading, fetched, sets]);

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 border-b border-slate-200 px-5 py-3 hover:bg-slate-50"
      >
        <div className="flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-violet-600" />
          <div className="text-left">
            <div className="text-sm font-semibold text-slate-900 inline-flex items-center gap-1">
              Lab Order Panels
              <InfoHint text="Lab bundles published in System Admin → Medical Dictionary → Value Set Library, or the built-in ones when none is published. A panel adds each of its tests to the order basket, already coded with LOINC. Nothing is ordered until the basket is signed." />
            </div>
            <div className="text-[11px] text-slate-500">{headerHint}</div>
          </div>
        </div>
        <ChevronDown
          className={`h-4 w-4 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div className="p-4 space-y-2">
          {loading && (
            <div className="text-xs text-slate-500 flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
            </div>
          )}
          {sets.map((panel) => (
            <div
              key={panel.setId}
              className="flex items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">
                  {panel.label}
                  {panel.category && (
                    <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                      {panel.category}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-500">
                  {panel.system} · {panel.members.length} codes
                  {panel.description ? ` · ${panel.description}` : ""}
                </div>
                {truncationNote(panel) && (
                  <div className="text-[11px] text-amber-700">{truncationNote(panel)}</div>
                )}
                <div className="mt-1 flex flex-wrap gap-1">
                  {panel.members.slice(0, 6).map((c) => (
                    <span
                      key={c.display}
                      className="inline-flex items-center gap-1 rounded-full bg-violet-100 text-violet-800 border border-violet-200 px-1.5 py-0.5 text-[10px]"
                    >
                      <span className="font-mono">{c.code}</span>
                      <span className="truncate max-w-[120px]">{c.display}</span>
                    </span>
                  ))}
                  {panel.members.length > 6 && (
                    <span className="text-[10px] text-slate-500">
                      +{panel.members.length - 6} more
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                disabled={panel.source !== "builtin" && !autoApi}
                onClick={() => void add(panel)}
                aria-label={`Add ${panel.label} to the basket`}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#0c2340] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0c2340]/90 disabled:opacity-50 shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                Add to basket
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
