import { careProfileFor } from "@/lib/clinical-scenarios";
import { CarePlanTable } from "@/components/chart/CarePlanTable";
import { CareGapsList } from "@/components/chart/CareGapsList";
import { anchorOffset } from "@/components/chart/styles";
import { Section } from "@/components/chart/WidgetHeader";
import type { PatientRecord } from "@/components/chart/types";

export function HealthMgmtView({ patient }: { patient: PatientRecord }) {
  const care = careProfileFor(patient);
  return (
    <div id="health-management" className={anchorOffset}>
      <Section title="Preventive care and screening">
        <CareGapsList />
      </Section>
      <Section title="Care plan and teaching">
        <CarePlanTable
          label="Care plan and teaching"
          rows={[
            { name: "Goals", charted: "Not charted", suggested: care.goals },
            {
              name: "Health maintenance and teaching",
              charted: "Not charted",
              suggested: care.healthMaintenance,
            },
          ]}
        />
      </Section>
    </div>
  );
}
