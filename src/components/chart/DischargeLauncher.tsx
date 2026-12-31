import { LogOut } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import { useChart } from "@/components/chart/chart-context";
import { EmptyLine } from "@/components/chart/DataGate";
import { smallButton } from "@/components/chart/styles";

/** The Orders tab's discharge section: opens the checklist, or shows the filed summary once the patient has left. */
export function DischargeLauncher() {
  const { patient, dischargedAt, openDischarge } = useChart();
  if (dischargedAt !== null)
    return (
      <div>
        <EmptyLine>Discharged {formatDateTime(dischargedAt)}.</EmptyLine>
        {patient.discharge_summary?.trim() && (
          <p className="whitespace-pre-wrap border-t border-border px-3 py-2 text-[13px]">
            {patient.discharge_summary}
          </p>
        )}
      </div>
    );
  return (
    <div>
      <EmptyLine>
        Opens the discharge checklist. A critical result that nobody has acknowledged blocks it.
      </EmptyLine>
      <div className="px-3 pb-3">
        <button type="button" className={smallButton} onClick={openDischarge}>
          <LogOut className="h-3.5 w-3.5" /> Start discharge
        </button>
      </div>
    </div>
  );
}
