import type { PageProps } from "../DashboardView";
import { ChartCard, EmptyChart, Legend } from "../ChartCard";
import { KpiCard } from "../KpiCard";
import { KpiGroup } from "../KpiGroup";
import { Heatmap } from "../charts/Heatmap";
import { DailyLine, InOutColumns, StackedColumns } from "../charts/time-charts";
import { FACILITIES, NOT_RECORDED } from "../tokens";
import { hourRange, int, pct, plural } from "../format";
import { isPartial } from "../store";
import {
  activeFacilities,
  applyFilters,
  facilityTotal,
  hourly,
  hoursInBed,
  inWindow,
  measure,
  total,
} from "../selectors";

export function Flow({ now, flow, completed, completedFailed, filters: f, dispatch }: PageProps) {
  const facs = activeFacilities(f);
  const facTag = isPartial(f) && "Facility filter only";
  const rows = inWindow(applyFilters(flow.rows, f), f.win);
  const cen = applyFilters(now.census, f);
  const admitted = total(cen, (r) => r.n);
  const late = total(cen, (r) => r.late);

  const adm = measure(rows, "adm");
  const dis = measure(rows, "dis");
  const recall = measure(rows, "recall");
  const net = adm - dis;
  const turnover = facilityTotal(now.beds, f, (b) => b.turnover);
  const free = facilityTotal(now.beds, f, (b) => b.total - b.occupied - b.turnover);
  const admHourly = hourly(rows, f.win, "adm");
  const disHourly = hourly(rows, f.win, "dis");
  const stay = hoursInBed(cen, f);

  const matrix = new Map<string, number>();
  const byDept = new Map<string, number>();
  const inFacs = applyFilters(now.census, f, "dept");
  for (const r of inFacs) {
    byDept.set(r.dept, (byDept.get(r.dept) ?? 0) + r.n);
    matrix.set(`${r.dept}|${r.fac}`, (matrix.get(`${r.dept}|${r.fac}`) ?? 0) + r.n);
  }
  const depts = [...byDept]
    .sort(
      (a, b) =>
        Number(a[0] === NOT_RECORDED) - Number(b[0] === NOT_RECORDED) ||
        b[1] - a[1] ||
        a[0].localeCompare(b[0]),
    )
    .map(([d]) => d);

  return (
    <div className="grid grid-cols-12 gap-3">
      <KpiGroup>
        <KpiCard
          label="Admitted now"
          value={int(admitted)}
          note={`across ${plural(facs.length, "facility", "facilities")}`}
        />
        <KpiCard
          label="Beds free, now"
          value={int(free)}
          note={isPartial(f) ? "All departments and payers" : `${int(turnover)} more in turnover`}
        />
        <KpiCard
          label={`Net flow, last ${f.win}h`}
          value={`${net > 0 ? "+" : ""}${int(net)}`}
          note={`${int(adm)} in, ${int(dis)} out`}
        />
        <KpiCard
          label="Past target discharge, now"
          value={int(late)}
          note={`${pct(late, admitted)} of current patients`}
        />
        <KpiCard
          label={`Returning patients, last ${f.win}h`}
          value={pct(recall, adm)}
          note={`${plural(recall, "recall visit")} admitted`}
        />
        <KpiCard
          label="Booked, next 24h"
          value={int(facilityTotal(now.booked_24h, f, (r) => r.n))}
          note={isPartial(f) ? "All departments and payers" : "follow-up visits due to arrive"}
        />
      </KpiGroup>

      <ChartCard
        title="Admissions and discharges by hour"
        sub={
          <div className="flex flex-wrap gap-x-3.5">
            <Legend
              items={[
                { label: "Admissions above", color: "var(--nd-mark)" },
                { label: "Discharges below", color: "var(--nd-out)" },
              ]}
            />
            <span>Times in UTC</span>
          </div>
        }
        className="col-span-12 min-[1100px]:col-span-8"
        table={{
          head: ["Hour", "Admissions", "Discharges"],
          rows: admHourly.map((a, i) => [hourRange(flow.as_of, f.win - 1 - i), a, disHourly[i]]),
        }}
      >
        {adm + dis ? (
          <InOutColumns admissions={admHourly} discharges={disHourly} asOf={flow.as_of} />
        ) : (
          <EmptyChart />
        )}
      </ChartCard>

      <ChartCard
        title="Hours since admission"
        sub="Current patients, stacked by facility"
        className="col-span-12 min-[1100px]:col-span-4"
        table={{
          head: ["Hours since admission", ...facs.map((x) => x.name)],
          rows: stay.map((s) => [s.label, ...facs.map((x) => s[x.key])]),
        }}
      >
        {admitted ? (
          <StackedColumns data={stay} facilities={facs} unit="patients" />
        ) : (
          <EmptyChart>No current patient matches these filters.</EmptyChart>
        )}
      </ChartCard>

      <ChartCard
        title="Bed board"
        sub={
          <Legend
            items={[
              { label: "Occupied (facility colour)", color: "var(--nd-mark)" },
              { label: "In turnover", color: "var(--warning-soft)", outline: "var(--warning)" },
              { label: "Free", color: "transparent", outline: "var(--nd-line-2)" },
            ]}
          />
        }
        tag={facTag}
        className="col-span-12"
        table={{
          head: ["Facility", "Beds", "Occupied", "In turnover", "Free"],
          rows: FACILITIES.flatMap((x) => {
            const b = now.beds.find((r) => r.fac === x.name);
            return b
              ? [[x.name, b.total, b.occupied, b.turnover, b.total - b.occupied - b.turnover]]
              : [];
          }),
        }}
      >
        <div className="grid grid-cols-1 gap-[18px] min-[640px]:grid-cols-2 min-[1100px]:grid-cols-5">
          {FACILITIES.map((x) => {
            const b = now.beds.find((r) => r.fac === x.name);
            if (!b) return null;
            const open = b.total - b.occupied - b.turnover;
            return (
              <button
                key={x.key}
                type="button"
                onClick={() => dispatch({ type: "focusFacility", key: x.key })}
                aria-pressed={!!f.fac?.includes(x.key)}
                aria-label={`${x.name}: ${b.occupied} occupied, ${b.turnover} in turnover, ${open} free. Filter the page`}
                className={`rounded text-left hover:bg-nd-hover ${facs.includes(x) ? "" : "opacity-30"}`}
              >
                <span className="block text-[12.5px] font-semibold">{x.name}</span>
                <span className="mb-2 block text-[11.5px] text-nd-ink-2">
                  {b.occupied} of {b.total} occupied, {open} free
                </span>
                <span className="grid grid-cols-5 gap-1">
                  {Array.from({ length: b.total }, (_, i) => (
                    <i
                      key={i}
                      className="h-[22px] rounded border-[1.5px]"
                      style={
                        i < b.occupied
                          ? { background: x.color, borderColor: x.color }
                          : i < b.occupied + b.turnover
                            ? { background: "var(--warning-soft)", borderColor: "var(--warning)" }
                            : { borderColor: "var(--nd-line-2)" }
                      }
                    />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </ChartCard>

      <ChartCard
        title="Who is in the beds"
        sub="Current patients by facility and department. Select a row to filter."
        className="col-span-12 min-[1100px]:col-span-7"
        table={{
          head: ["Department", ...FACILITIES.map((x) => x.name)],
          rows: depts.map((d) => [d, ...FACILITIES.map((x) => matrix.get(`${d}|${x.name}`) ?? 0)]),
        }}
      >
        {depts.length ? (
          <Heatmap
            rows={depts.map((d) => ({ key: d, label: d }))}
            columns={FACILITIES.map((x) => ({
              key: x.name,
              head: (
                <span title={x.specialty} className="block leading-tight">
                  <span className="block truncate font-medium text-nd-ink">{x.short}</span>
                  <span className="hidden truncate text-[10.5px] sm:block">{x.specialtyShort}</span>
                </span>
              ),
            }))}
            value={(d, name) => matrix.get(`${d}|${name}`) ?? 0}
            cellTitle={(d, name, v) => `${d} at ${name}: ${plural(v, "patient")}`}
            onRow={(dept) => dispatch({ type: "dept", dept })}
            dimRow={(d) => !!f.dept && f.dept !== d}
            dimColumn={(name) => !facs.some((x) => x.name === name)}
            numbers
            labelWidth={138}
            rowHeight={23}
          />
        ) : (
          <EmptyChart>No current patient matches these filters.</EmptyChart>
        )}
      </ChartCard>

      <ChartCard
        title="Patient records retired per day"
        sub="Removed by the retention job after discharge, by UTC day, last 90 days"
        tag="Network only"
        className="col-span-12 min-[1100px]:col-span-5"
        table={
          completed && { head: ["Day", "Records"], rows: completed.days.map((d) => [d.day, d.n]) }
        }
      >
        {completed && completed.days.length > 0 ? (
          <DailyLine days={completed.days} unit="records retired" />
        ) : (
          <EmptyChart>
            {completed
              ? "No finished day yet."
              : completedFailed
                ? "The daily counts could not be loaded. Retrying."
                : "Loading daily counts…"}
          </EmptyChart>
        )}
      </ChartCard>
    </div>
  );
}
