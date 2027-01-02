import type { PageProps } from "../DashboardView";
import { AttentionList } from "../AttentionList";
import { ChartCard, EmptyChart, Legend } from "../ChartCard";
import { DeltaNote, KpiCard } from "../KpiCard";
import { KpiGroup } from "../KpiGroup";
import { ReportTable, TableGrid } from "../ReportTable";
import { scorecardTable, byLateShare } from "../scorecard";
import { LevelPill } from "../AttentionList";
import { facilityRows, LEVELS, shareTable, workTable } from "../report";
import { Heatmap } from "../charts/Heatmap";
import { RankedBars } from "../charts/RankedBars";
import { CensusArea } from "../charts/time-charts";
import { FACILITIES } from "../tokens";
import { hourMark, hourRange, int, pct, plural, usd } from "../format";
import { coverage } from "../insights";
import { attentionItems, facilityLevel, LEVEL_LABEL, THRESHOLDS } from "../thresholds";
import { isPartial } from "../store";
import type { TableData } from "../export";
import {
  activeFacilities,
  applyFilters,
  censusPoints,
  delta,
  facilityStats,
  facilityTotal,
  hourly,
  inWindow,
  measure,
  ranked,
  total,
} from "../selectors";

export function Executive({
  now,
  flow,
  census,
  censusFailed,
  filters: f,
  dispatch,
  onPatients,
}: PageProps) {
  const facs = activeFacilities(f);
  const partial = isPartial(f);
  const facTag = partial && "Facility filter only";
  const day = applyFilters(flow.rows, f); // all 24 hours, for the comparisons
  const rows = inWindow(day, f.win);
  const windowed = (skip: "fac" | "dept" | "payer") =>
    inWindow(applyFilters(flow.rows, f, skip), f.win);

  const cen = applyFilters(now.census, f);
  const admitted = total(cen, (r) => r.n);
  const late = total(cen, (r) => r.late);
  const beds = facilityTotal(now.beds, f, (b) => b.total);
  const byFacility = applyFilters(now.census, f, "fac");
  const admittedAt = (name: string) =>
    total(
      byFacility.filter((r) => r.fac === name),
      (r) => r.n,
    );
  const bedsAt = (name: string) => now.beds.find((b) => b.fac === name)?.total ?? 0;

  const dis = measure(rows, "dis");
  const disHourly = hourly(rows, f.win, "dis");
  const stayTrend = hourly(rows, f.win, "los_sum")
    .map((v, i) => (disHourly[i] ? v / disHourly[i] : null))
    .filter((v) => v !== null);

  const stats = facilityStats(now, flow, f.win);
  const activeStats = stats.filter((s) => !f.fac || f.fac.includes(s.key));
  const points = census ? censusPoints(census, f) : [];
  const depts = ranked(windowed("dept"), "dept", "adm");
  const payers = ranked(windowed("payer"), "payer", "adm");

  const heat = new Map<string, number>();
  for (const r of windowed("fac"))
    heat.set(`${r.fac}|${r.h}`, (heat.get(`${r.fac}|${r.h}`) ?? 0) + (r.adm ?? 0));
  const hours = Array.from({ length: f.win }, (_, i) => f.win - 1 - i);
  const step = f.win > 12 ? 6 : 3;
  const last = `last ${f.win}h`;

  const alerts = {
    open: facilityTotal(now.alerts, f, (a) => a.open),
    raised: facilityTotal(now.alerts, f, (a) => a.raised_24h),
    period: coverage(now.since?.alert, now.as_of, 24) ?? undefined,
  };
  const attention = attentionItems(activeStats, alerts, f.win);

  const occupancyNote = `${admitted} of ${beds} beds, ${Math.max(0, beds - admitted)} not occupied`;
  const occupancy: TableData = {
    head: ["Facility", "Admitted patients", "Staffed beds", "Occupancy"],
    rows: FACILITIES.map((x) => {
      const [n, of] = [admittedAt(x.name), bedsAt(x.name)];
      // under a department filter the patients are a part, so a percentage would read as the whole facility
      return [x.name, n, of, partial ? "n/a" : pct(n, of)];
    }),
  };
  const censusTable: TableData | undefined = census && {
    head: ["Time (UTC)", ...facs.map((x) => x.name), "Total"],
    rows: points.map((p) => [
      p.h ? `${hourMark(census.as_of, p.h)}, ${p.h}h ago` : "now",
      ...facs.map((x) => p[x.key]),
      p.total,
    ]),
  };
  const censusEmpty = censusFailed
    ? "The census could not be loaded. Retrying."
    : "Loading census…";
  const deptTable = shareTable("Department", "Admissions", depts);
  const payerTable = shareTable("Payer", "Admissions", payers);
  const arrivals: TableData = {
    head: ["Hour", ...FACILITIES.map((x) => x.name), "Total"],
    rows: hours.map((h) => {
      const n = FACILITIES.map((x) => heat.get(`${x.name}|${h}`) ?? 0);
      return [hourRange(flow.as_of, h), ...n, n.reduce((a, b) => a + b, 0)];
    }),
  };

  const ranking = byLateShare(stats);
  const byKey = facilityRows(f, dispatch);

  if (f.view === "visuals")
    return (
      <div className="grid grid-cols-12 gap-3">
        <ChartCard
          title="Bed occupancy"
          link="Facility scorecard"
          sub="Admitted patients against staffed beds, now"
          className="col-span-12 min-[1100px]:col-span-4"
          table={occupancy}
        >
          <div className="flex h-full flex-col gap-3.5">
            <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
              <span className="text-[3.5rem] font-semibold leading-none tracking-[-0.035em]">
                {partial ? int(admitted) : pct(admitted, beds)}
              </span>
              <span className="pb-1.5 text-nd-ink-2">
                {partial ? "admitted patients match the filters" : occupancyNote}
              </span>
            </div>
            <ul className="flex flex-1 flex-col justify-evenly gap-1.5 text-[max(0.78125rem,11px)]">
              {FACILITIES.map((x) => {
                const n = admittedAt(x.name);
                const of = bedsAt(x.name);
                return (
                  <li key={x.key} className={facs.includes(x) ? "" : "opacity-30"}>
                    <button
                      type="button"
                      onClick={() => dispatch({ type: "focusFacility", key: x.key })}
                      aria-pressed={!!f.fac?.includes(x.key)}
                      aria-label={`${x.name}, ${n} patients, ${of} beds. Filter the page`}
                      title={x.specialty}
                      className="grid w-full grid-cols-[148px_1fr_48px] items-center gap-2.5 rounded text-left hover:bg-nd-hover"
                    >
                      <span className="truncate font-medium">{x.name}</span>
                      <span className="h-3 overflow-hidden rounded bg-nd-mark-soft">
                        <i
                          className="block h-full rounded"
                          style={{
                            width: `${of ? Math.min(100, (100 * n) / of) : 0}%`,
                            background: x.color,
                          }}
                        />
                      </span>
                      <span className="text-right tabular-nums text-nd-ink-2">
                        {n} / {of}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </ChartCard>

        <ChartCard
          title="Census by facility"
          sub="Patients in a bed at each hour, last 28 hours. Times in UTC."
          tag={facTag}
          className="col-span-12 min-[1100px]:col-span-8"
          table={censusTable}
        >
          {census && points.length > 0 ? (
            <div className="flex h-full flex-col">
              <Legend items={facs.map((x) => ({ label: x.name, color: x.color }))} />
              <CensusArea points={points} facilities={facs} beds={beds} asOf={census.as_of} />
            </div>
          ) : (
            <EmptyChart>{censusEmpty}</EmptyChart>
          )}
        </ChartCard>

        <ChartCard
          title="Admissions by department"
          sub={`Last ${f.win} hours. Select a bar to filter the page.`}
          className="col-span-12 min-[1100px]:col-span-4"
          table={deptTable}
        >
          <RankedBars
            items={depts}
            selected={f.dept}
            onSelect={(dept) => dispatch({ type: "dept", dept })}
            unit="admissions"
          />
        </ChartCard>

        <div className="col-span-12 flex min-w-0 flex-col gap-3 min-[1100px]:col-span-8">
          <ChartCard
            title="When patients arrive"
            sub={`Admissions by facility and hour, last ${f.win} hours. Times in UTC.`}
            table={arrivals}
          >
            <Heatmap
              rows={FACILITIES.map((x) => ({ key: x.name, label: x.short, title: x.name }))}
              columns={hours.map((h) => ({
                key: String(h),
                foot: h % step === 0 ? hourMark(flow.as_of, h) : undefined,
              }))}
              value={(r, c) => heat.get(`${r}|${c}`) ?? 0}
              cellTitle={(r, c, v) =>
                `${r}, ${hourRange(flow.as_of, Number(c))}: ${plural(v, "admission")}`
              }
              onRow={(name) =>
                dispatch({
                  type: "focusFacility",
                  key: FACILITIES.find((x) => x.name === name)!.key,
                })
              }
              dimRow={(name) => !facs.some((x) => x.name === name)}
              labelWidth={88}
              rowHeight={33}
            />
          </ChartCard>
          <ChartCard
            title="Admissions by payer"
            sub={`Last ${f.win} hours. Select a bar to filter the page.`}
            className="flex-1"
            table={payerTable}
          >
            <RankedBars
              items={payers}
              selected={f.payer}
              onSelect={(payer) => dispatch({ type: "payer", payer })}
              unit="admissions"
              labelWidth={150}
              columns={2}
            />
          </ChartCard>
        </div>
      </div>
    );

  return (
    <div className="grid grid-cols-12 gap-3">
      <KpiGroup grid="grid-cols-2 min-[900px]:grid-cols-4">
        <KpiCard
          label="Bed occupancy, now"
          value={partial ? int(admitted) : pct(admitted, beds)}
          unit={partial ? "patients" : undefined}
          note={partial ? "admitted, matching the filters" : occupancyNote}
        />
        <KpiCard
          label={`Admissions, ${last}`}
          value={int(measure(rows, "adm"))}
          note={<DeltaNote d={delta(day, f.win, "adm")} />}
          spark={hourly(rows, f.win, "adm")}
        />
        <KpiCard
          label={`Discharges, ${last}`}
          value={int(dis)}
          note={<DeltaNote d={delta(day, f.win, "dis")} good="up" />}
          spark={disHourly}
        />
        <KpiCard
          label={`Average length of stay, ${last}`}
          value={dis ? (measure(rows, "los_sum") / dis).toFixed(1) : "n/a"}
          unit={dis ? "hours" : undefined}
          note={<DeltaNote d={delta(day, f.win, "los_sum", "dis")} good="down" />}
          spark={stayTrend}
        />
        <KpiCard
          label="Past target discharge, now"
          value={int(late)}
          unit={`of ${int(admitted)}`}
          note={
            admitted ? (
              <>
                <span
                  className={`font-semibold ${late / admitted > THRESHOLDS.pastTarget.watch ? "text-nd-act" : "text-nd-ink"}`}
                >
                  {pct(late, admitted)}
                </span>{" "}
                of current patients
              </>
            ) : (
              "No current patients"
            )
          }
        />
        <KpiCard
          label={`Billed, ${last}`}
          value={usd(measure(rows, "billed"))}
          note={<DeltaNote d={delta(day, f.win, "billed")} good="up" />}
          spark={hourly(rows, f.win, "billed")}
        />
        <KpiCard
          label="Open receivables, now"
          value={usd(facilityTotal(now.ar, f, (r) => r.amt))}
          note={
            partial
              ? "All departments and payers"
              : `${plural(
                  facilityTotal(now.ar, f, (r) => r.n),
                  "invoice",
                )} issued and not yet paid`
          }
        />
        <KpiCard
          label="Safety alerts waiting, now"
          value={int(alerts.open)}
          tag={facTag}
          note={`${int(alerts.raised)} raised ${alerts.period ?? "in the last 24 hours"}`}
        />
      </KpiGroup>

      <ReportTable
        title="Facility scorecard"
        sub={`Ranked by share of patients past target discharge. Flow and billing cover the last ${f.win} hours. Select a facility to filter.`}
        tag={facTag}
        className="col-span-12"
        table={scorecardTable(stats)}
        ranks={LEVELS}
        bars={[2, 4, 7, 8]}
        row={(i) => byKey(ranking[i].key)}
        cell={(i, c) => (c === 1 ? <LevelPill level={facilityLevel(ranking[i])} /> : undefined)}
      />
      <TableGrid>
        <ChartCard
          title="Needs attention"
          sub="Rules checked on every refresh"
          tag={facTag}
          table={{
            head: ["Finding", "Level", "Detail"],
            rows: attention.map((i) => [i.title, LEVEL_LABEL[i.level], i.detail]),
          }}
        >
          <AttentionList
            items={attention}
            onGo={(go) =>
              go.to === "patients" ? onPatients(go.fac) : dispatch({ type: "page", page: go.to })
            }
          />
        </ChartCard>

        <ReportTable
          title="Open alerts, receivables and visits"
          sub="Work waiting at each facility, now"
          tag={facTag}
          table={workTable(now, stats)}
          bars={[4]}
          row={(i) => byKey(stats[i].key)}
        />
        <ReportTable
          title="Admissions by department"
          sub={`Last ${f.win} hours. Select a department to filter the page.`}
          table={deptTable}
          bars={[1]}
          row={(i) => ({
            selected: f.dept === depts[i].key,
            onSelect: () => dispatch({ type: "dept", dept: depts[i].key }),
          })}
        />
        <ReportTable
          title="Admissions by payer"
          sub={`Last ${f.win} hours. Select a payer to filter the page.`}
          table={payerTable}
          bars={[1]}
          row={(i) => ({
            selected: f.payer === payers[i].key,
            onSelect: () => dispatch({ type: "payer", payer: payers[i].key }),
          })}
        />
        <ReportTable
          title="When patients arrive"
          sub={`Admissions by hour and facility, last ${f.win} hours. Times in UTC.`}
          table={arrivals}
          sequence
        />
        <ReportTable
          title="Census by facility"
          sub="Patients in a bed at each hour, last 28 hours. Times in UTC."
          tag={facTag}
          table={censusTable}
          sequence
          empty={censusEmpty}
        />
      </TableGrid>
      <p className="sr-only" aria-live="polite">
        {activeStats
          .filter((s) => facilityLevel(s) === "act")
          .map((s) => `${s.name}: ${LEVEL_LABEL.act}`)
          .join(". ")}
      </p>
    </div>
  );
}
