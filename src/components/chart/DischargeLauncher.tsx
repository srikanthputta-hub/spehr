import { LogOut } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import { useChart } from "@/components/chart/chart-context";
import { EmptyLine } from "@/components/chart/DataGate";
import { smallButton } from "@/components/chart/styles";

/**
 * Integration slot: the Orders tab's discharge section. Takes no props; the patient comes from useChart().
 * To put the discharge checklist here, render it in place of this body. Today it opens the existing dialog.
 */
export function DischargeLauncher() {
  const { dischargedAt, openDischarge } = useChart();
  if (dischargedAt !== null)
    return <EmptyLine>Discharged {formatDateTime(dischargedAt)}.</EmptyLine>;
  return (
    <div>
      <EmptyLine>
        Pending results must be reviewed and medications reconciled before discharge.
      </EmptyLine>
      <div className="px-3 pb-3">
        <button type="button" className={smallButton} onClick={openDischarge}>
          <LogOut className="h-3.5 w-3.5" /> Start discharge
        </button>
      </div>
    </div>
  );
}
