import { useMemo } from "react";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { useBedCount } from "@/components/admissions/useBedCount";
import { SummaryLine } from "@/components/common/SummaryLine";
import { departmentRows, houseTotal } from "@/lib/house-summary";
import { DATA_WINDOW_HOURS, encounterCounts } from "@/lib/shift-staffing";
import { Backlogs } from "./Backlogs";
import { Departments } from "./Departments";
import { Staffing } from "./Staffing";
import { Transfers } from "./Transfers";
import { useHouse } from "./useHouse";
import { useTransfers } from "./useTransfers";

/** The house at a glance: patients by department, what waits, who leaves, and who works. */
export function HouseOverview({ facility, admin }: { facility: string; admin: string }) {
  const house = useHouse(facility);
  const transfers = useTransfers(facility, admin, house.reload);
  const beds = useBedCount(facility);
  const { patients, precautions } = house;
  const { pending } = transfers;

  const rows = useMemo(
    () =>
      patients &&
      departmentRows(
        patients.filter((p) => p.status === "Admitted"),
        precautions,
        pending && new Set(pending.map((t) => t.patient_mrn)),
        new Date(),
      ),
    [patients, precautions, pending],
  );
  const total = rows && houseTotal(rows);
  const counts = patients && encounterCounts(patients, Date.now());
  // "…" while something is read; words when it could not be.
  const shown = (n: number | undefined) => n ?? (house.error ? "not known" : null);

  return (
    <>
      <SummaryLine
        label="The house now"
        figures={[
          { label: "Admitted", value: shown(counts?.admitted) },
          {
            label: "Beds free",
            value: beds && beds.available,
            note: beds && `of ${beds.total}`,
            tone: beds?.available === 0 ? "warning" : undefined,
          },
          { label: "Beds being cleaned", value: beds && beds.turnover },
          { label: "Discharge planned today", value: shown(total?.leaving) },
          { label: `Admitted in ${DATA_WINDOW_HOURS} h`, value: shown(counts?.admissions) },
          { label: `Discharged in ${DATA_WINDOW_HOURS} h`, value: shown(counts?.discharges) },
        ]}
      >
        <CohortCountsStrip facilityName={facility} />
      </SummaryLine>
      {/* In one column the decisions come before the staffing. */}
      <div className="grid xl:grid-cols-[minmax(0,1fr)_26rem] xl:grid-rows-[auto_1fr]">
        <div className="min-w-0">
          <Departments rows={rows} error={house.error} onRetry={() => void house.reload()} />
        </div>
        <div className="min-w-0 border-line xl:row-span-2 xl:border-l">
          <Transfers transfers={transfers} />
          <Backlogs backlogs={house.backlogs} />
        </div>
        <div className="min-w-0">
          <Staffing facility={facility} census={counts && counts.admitted} />
        </div>
      </div>
    </>
  );
}
