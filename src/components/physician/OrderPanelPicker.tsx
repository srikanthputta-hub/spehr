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
    if (!fetched) return "Open to see the lab panels.";
    if (sets[0]?.source === "builtin")
      return `${sets.length} built-in panels. Panels published in the Value Set Library replace them.`;
    if (!autoApi) return "AUTO API engine OFF — published panels cannot be ordered.";
    return `${sets.length} published panel${sets.length === 1 ? "" : "s"} available.`;
  }, [autoApi, loading, fetched, sets]);

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
      {/* The button's click area is the whole heading; the hint beside it stays a control of its own. */}
      <div
        className={`relative flex min-h-12 items-center justify-between gap-2 px-4 py-2 transition-colors hover:bg-slate-50 ${open ? "rounded-t-xl border-b border-slate-200" : "rounded-xl"}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <FlaskConical className="h-4 w-4 shrink-0 text-violet-600" />
          <div className="min-w-0 text-left">
            <div className="flex items-center gap-1 text-sm font-semibold text-slate-900">
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                className="static min-h-0 font-semibold before:absolute before:inset-0 before:rounded-xl focus-visible:outline-none! focus-visible:before:outline-2 focus-visible:before:-outline-offset-2 focus-visible:before:outline-ring"
              >
                Lab Order Panels
              </button>
              <InfoHint
                className="relative"
                text="Lab bundles published in System Admin → Medical Dictionary → Value Set Library, or the built-in ones when none is published. A panel adds each of its tests to the order basket, already coded with LOINC. Nothing is ordered until the basket is signed."
              />
            </div>
            <div className="text-[11px] text-slate-500">{headerHint}</div>
          </div>
        </div>
        <ChevronDown
          aria-hidden
          className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </div>
      {open && (
        <div className="space-y-2 px-4 py-3">
          {loading && (
            <div className="text-xs text-slate-500 flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
            </div>
          )}
          {sets.map((panel) => (
            <div
              key={panel.setId}
              className="flex items-start justify-between gap-x-3 gap-y-2 rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2 max-sm:flex-col"
            >
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900">
                  {panel.label}
                  {panel.category && (
                    <span className="ml-2 whitespace-nowrap rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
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
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  {panel.members.slice(0, 6).map((c) => (
                    <span
                      key={c.display}
                      className="inline-flex items-center gap-1 rounded-full bg-violet-100 text-violet-800 border border-violet-200 px-2 py-0.5 text-[11px]"
                    >
                      <span className="font-mono">{c.code}</span>
                      <span className="truncate max-w-[160px]">{c.display}</span>
                    </span>
                  ))}
                  {panel.members.length > 6 && (
                    <span className="text-[11px] text-slate-500">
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
                className="inline-flex items-center gap-1.5 rounded-md bg-navy h-8 whitespace-nowrap px-3 text-xs font-semibold text-white hover:bg-navy/90 disabled:opacity-50 shrink-0"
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
