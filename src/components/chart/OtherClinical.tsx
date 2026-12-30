import { careProfileFor } from "@/lib/clinical-scenarios";
import { formatDateTime } from "@/lib/format";
import { resultForSex } from "@/lib/sex-specific-labs";
import { CarePlanTable } from "@/components/chart/CarePlanTable";
import { useChart } from "@/components/chart/chart-context";
import { DataGate } from "@/components/chart/DataGate";
import { testStatus } from "@/components/chart/logic/orders";
import { isMicrobiology } from "@/components/chart/logic/results";
import { tdClass, thClass } from "@/components/chart/styles";
import { Section } from "@/components/chart/WidgetHeader";
import { cn } from "@/lib/utils";

/** Cultures, urinalysis and similar tests actually ordered for the patient, in any status. */
export function MicrobiologyList() {
  const { labs, patient } = useChart();
  return (
    <Section id="microbiology" title="Microbiology">
      <DataGate
        data={{ ...labs, rows: labs.rows?.filter(isMicrobiology) ?? null }}
        what="Microbiology"
        empty="No microbiology ordered."
      >
        {(rows) => (
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[560px]" aria-label="Microbiology">
              <thead>
                <tr>
                  <th className={thClass}>Test</th>
                  <th className={cn(thClass, "w-1/3")}>Result</th>
                  <th className={thClass}>Status</th>
                  <th className={thClass}>Time</th>
                  <th className={thClass}>Ordered by</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => {
                  const final = testStatus(m.status) === "Final";
                  return (
                    <tr key={m.id}>
                      <th scope="row" className={cn(tdClass, "text-left font-semibold")}>
                        {m.test_type}
                      </th>
                      <td className={cn(tdClass, "whitespace-pre-wrap")}>
                        {final && m.result_value ? (
                          resultForSex(m.test_type, m.result_value, patient.gender)
                        ) : (
                          <span className="text-ink-3">
                            {final ? "No result on file" : "No result yet"}
                          </span>
                        )}
                      </td>
                      <td className={tdClass}>{testStatus(m.status)}</td>
                      <td className={cn(tdClass, "whitespace-nowrap tabular-nums")}>
                        {formatDateTime(m.created_at)}
                      </td>
                      <td className={tdClass}>{m.ordered_by ?? "Not recorded"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DataGate>
    </Section>
  );
}

const NO_ORDER = "No order on file";

/** No diet or activity order is stored; what the care plan suggests is shown as that. */
export function DietActivity() {
  const care = careProfileFor(useChart().patient);
  return (
    <Section id="diet-activity" title="Diet and activity">
      <CarePlanTable
        label="Diet and activity"
        rows={[
          { name: "Diet", charted: NO_ORDER, suggested: [care.diet], testId: "diet" },
          { name: "Activity", charted: NO_ORDER, suggested: [care.activity] },
          { name: "Precautions", charted: NO_ORDER, suggested: [care.precautions] },
        ]}
      />
    </Section>
  );
}
