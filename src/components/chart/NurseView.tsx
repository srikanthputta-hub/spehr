import { careProfileFor } from "@/lib/clinical-scenarios";
import { CarePlanTable } from "@/components/chart/CarePlanTable";
import { Section } from "@/components/chart/WidgetHeader";
import type { PatientRecord } from "@/components/chart/types";

const NOT_CHARTED = "Not charted";

/** The chart stores no nursing assessment, intake and output or referral, so it says so instead of showing values. */
export function NurseView({ patient }: { patient: PatientRecord }) {
  const care = careProfileFor(patient);
  return (
    <Section id="nursing" title="Nursing and allied health">
      <CarePlanTable
        label="Nursing and allied health"
        rows={[
          { name: "Nursing assessment", charted: NOT_CHARTED, suggested: [] },
          { name: "Intake and output (8 h)", charted: NOT_CHARTED, suggested: [] },
          {
            name: "Nursing priorities",
            charted: NOT_CHARTED,
            suggested: care.nursing,
            testId: "nursing-priorities",
          },
          {
            name: "Allied health consults",
            charted: NOT_CHARTED,
            suggested: care.consults ?? [],
          },
        ]}
      />
    </Section>
  );
}
