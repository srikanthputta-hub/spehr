import { Printer } from "lucide-react";
import { InlineError } from "@/components/common/InlineError";
import { PrintDocument } from "@/components/print/PrintDocument";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { withRecordedAllergies } from "@/lib/allergies";
import { formatDateTime } from "@/lib/format";
import { DischargeNarrative } from "./DischargeNarrative";
import { useDischargeChart, type CensusPatient } from "./useDischargeChart";

/**
 * The summary of a stay as it prints. It is only called a discharge summary once the patient is discharged; before
 * that it is a draft of the chart as it stands.
 */
export function DischargeSummaryDialog({
  patient,
  name,
  facility,
  onClose,
}: {
  patient: CensusPatient;
  name: string;
  facility: string;
  onClose: () => void;
}) {
  const { chart, reload } = useDischargeChart(patient);
  const discharged = !!patient.discharge_time;
  const title = discharged ? "Discharge summary" : "Draft summary, patient still admitted";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl" bodyClassName="block p-0 sm:p-0">
        <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-line bg-surface px-4 py-2 pr-12 print:hidden">
          <DialogTitle className="text-base">
            {discharged ? "Discharge summary" : "Draft summary"} for {name}
          </DialogTitle>
          <Button
            size="sm"
            className="ml-auto"
            disabled={!chart || chart.failed.length > 0}
            onClick={() => window.print()}
          >
            <Printer aria-hidden /> {discharged ? "Print" : "Print draft"}
          </Button>
        </div>
        <div className="bg-surface px-4 py-6 text-sm text-ink sm:px-8 print:p-0">
          {!patient.mrn ? (
            <p>This patient has no MRN, so there is no chart to read.</p>
          ) : !chart ? (
            <p className="text-ink-2">Reading the chart…</p>
          ) : chart.failed.length > 0 ? (
            // A summary with a part missing would say that nothing was given or found.
            <InlineError
              message={`The summary cannot be shown. Could not be read: ${chart.failed.join(", ")}.`}
              onRetry={reload}
            />
          ) : (
            <PrintDocument
              title={title}
              patient={{
                ...patient,
                name,
                facility_name: facility,
                charted_allergies: chart.allergies,
              }}
              notice={
                discharged
                  ? "Compiled by the simulation from the chart. Not reviewed by a clinician."
                  : "Not a discharge document. It shows the chart as it stands now and will change before discharge."
              }
            >
              <p className="mb-2">
                <span className="text-ink-2">Chief complaint: </span>
                {patient.chief_complaint ?? "Not recorded"}
              </p>
              <DischargeNarrative
                patient={patient}
                name={name}
                chart={chart}
                // The heading and the text name the same allergies.
                allergies={withRecordedAllergies(chart.allergies, patient)}
              />
              <p className="mt-6 border-t border-line pt-2 text-xs text-ink-2">
                {chart.clinicianNote
                  ? "The clinician's discharge note, with chart data compiled by the simulation."
                  : "Draft compiled by the simulation."}{" "}
                Not reviewed by a clinician. Compiled {formatDateTime(new Date())}.
              </p>
            </PrintDocument>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
