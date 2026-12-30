import { useChart } from "@/components/chart/chart-context";
import { DataGate } from "@/components/chart/DataGate";
import { HistoryList } from "@/components/chart/HistoryList";
import { marSections, medName } from "@/components/chart/logic/mar";
import { tdClass, thClass } from "@/components/chart/styles";
import { Section } from "@/components/chart/WidgetHeader";
import { cn } from "@/lib/utils";

/** What the patient took before admission. These are not inpatient orders and are never given from here. */
export function HomeMedications() {
  const { meds, patient } = useChart();
  const home = meds.rows && marSections(meds.rows).home;
  return (
    <Section id="home-medications" title="Home medications">
      {home?.length ? (
        <>
          <table className="w-full" data-testid="home-medications">
            <thead>
              <tr>
                <th className={thClass}>Medication</th>
                <th className={thClass}>Dose</th>
                <th className={thClass}>Route</th>
                <th className={thClass}>Frequency</th>
              </tr>
            </thead>
            <tbody>
              {home.map((m) => (
                <tr key={m.id}>
                  <th scope="row" className={cn(tdClass, "text-left font-semibold")}>
                    {medName(m)}
                  </th>
                  <td className={tdClass}>{m.dose || "Not recorded"}</td>
                  <td className={tdClass}>{m.route || "Not recorded"}</td>
                  <td className={tdClass}>{m.frequency || "Not recorded"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-2 py-1 text-xs text-ink-3">
            Recorded at admission. These are not inpatient orders and are not given from this list.
          </p>
        </>
      ) : (
        // The admission form's own text, where no list was entered. A list that failed to load says so first.
        <>
          <DataGate
            data={{ ...meds, rows: meds.rows && [0] }}
            what="The home medication list"
            empty=""
          >
            {() => null}
          </DataGate>
          <HistoryList
            raw={null}
            items={(patient.current_medications ?? "")
              .split(/;|\n/)
              .map((s) => s.trim())
              .filter(Boolean)}
            emptyLabel="No home medications documented."
          />
        </>
      )}
    </Section>
  );
}
