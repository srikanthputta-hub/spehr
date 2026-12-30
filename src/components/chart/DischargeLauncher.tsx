import { formatDateTime } from "@/lib/format";
import { useChart } from "@/components/chart/chart-context";
import { EmptyLine } from "@/components/chart/DataGate";
import { Section } from "@/components/chart/WidgetHeader";
import { Button } from "@/components/ui/button";

/** The Orders tab's discharge section: opens the checklist, or shows the filed summary once the patient has left. */
export function DischargeLauncher() {
  const { patient, dischargedAt, openDischarge } = useChart();
  const summary = patient.discharge_summary?.trim();
  return (
    <Section
      id="discharge"
      title="Discharge"
      actions={
        dischargedAt === null && (
          <Button size="sm" variant="outline" className="h-6" onClick={openDischarge}>
            Start discharge
          </Button>
        )
      }
    >
      {dischargedAt === null ? (
        <EmptyLine>
          The checklist opens first. A critical result that nobody has acknowledged blocks it.
        </EmptyLine>
      ) : (
        <>
          <EmptyLine>Discharged {formatDateTime(dischargedAt)}.</EmptyLine>
          {summary && (
            <p className="max-w-[75ch] whitespace-pre-wrap border-t border-line px-2 py-1.5 text-sm">
              {summary}
            </p>
          )}
        </>
      )}
    </Section>
  );
}
