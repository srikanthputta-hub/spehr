import { Plus } from "lucide-react";
import { useChart } from "@/components/chart/chart-context";
import { EmptyLine } from "@/components/chart/DataGate";
import { smallButton } from "@/components/chart/styles";

/**
 * Integration slot: the Orders tab's order entry. Takes no props; the patient and actions come from useChart().
 * To put the order basket here, render it in place of this body. Today it opens the existing order dialog.
 */
export function OrdersLauncher() {
  const { cds, openOrders, openProtocol } = useChart();
  const suggestion = cds.rows?.[0];
  return (
    <div>
      <EmptyLine>
        Laboratory, imaging and medication orders, checked for safety before signing.
      </EmptyLine>
      <div className="flex flex-wrap gap-2 px-3 pb-3">
        <button type="button" className={smallButton} onClick={openOrders}>
          <Plus className="h-3.5 w-3.5" /> New order
        </button>
        {suggestion && (
          <button type="button" className={smallButton} onClick={openProtocol}>
            Open suggested order set: {suggestion.label.split(" — ")[0].replace(/^[^\p{L}]+/u, "")}
          </button>
        )}
      </div>
    </div>
  );
}
