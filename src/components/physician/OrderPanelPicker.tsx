import { useEffect, useState } from "react";
import { addToBasket, tellAdded } from "@/components/orders/OrderBasket";
import { Button } from "@/components/ui/button";
import { useAutoApiEnabled } from "@/hooks/useAutomationEnabled";
import { truncationNote, type OrderPanel } from "@/lib/order-panels";
import type { OrderPatient } from "@/lib/order-placement";
import { loadOrderPanels, panelLines } from "@/lib/order-search";
import { BrowseList } from "./BrowseList";

/**
 * Laboratory panels to order from: the published ones, or the built-in ones when none is published. One click adds the
 * tests of a panel to the unsigned orders, up to the panel's cap and without those already on order.
 */
export function OrderPanelPicker({ patient }: { patient: OrderPatient }) {
  const autoApi = useAutoApiEnabled();
  const [open, setOpen] = useState(false);
  const [panels, setPanels] = useState<OrderPanel[] | null>(null);

  useEffect(() => {
    if (!open || panels) return;
    let active = true;
    void loadOrderPanels().then((p) => active && setPanels(p));
    return () => {
      active = false;
    };
  }, [open, panels]);

  const add = async (panel: OrderPanel) =>
    tellAdded(
      await addToBasket(
        patient,
        panelLines(panel).map((l) => ({ ...l, group: panel.label })),
      ),
    );
  const blocked = (p: OrderPanel) => p.source !== "builtin" && !autoApi;

  return (
    <BrowseList title="Laboratory panels" open={open} onOpen={setOpen}>
      {!panels && <li className="px-3 py-1 text-ink-3">Reading…</li>}
      {panels?.map((p) => (
        <li key={p.setId} className="flex items-center justify-between gap-3 px-3 py-1">
          <div className="min-w-0">
            <span className="font-semibold">{p.label}</span>{" "}
            <span className="text-xs text-ink-2">{p.members.map((m) => m.display).join(", ")}</span>
            {truncationNote(p) && (
              <span className="block text-xs text-warning">{truncationNote(p)}</span>
            )}
            {blocked(p) && (
              <span className="block text-xs text-ink-2">
                Published panels cannot be ordered while automation is off.
              </span>
            )}
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={blocked(p)}
            onClick={() => void add(p)}
            aria-label={`Add ${p.label} to the unsigned orders`}
          >
            Add
          </Button>
        </li>
      ))}
    </BrowseList>
  );
}
