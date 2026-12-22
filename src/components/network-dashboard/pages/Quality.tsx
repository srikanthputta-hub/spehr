import type { PageProps } from "../DashboardView";
import { ChartCard, EmptyChart } from "../ChartCard";
import { KpiCard } from "../KpiCard";
import { KpiGroup } from "../KpiGroup";
import { ReportTable, TableGrid } from "../ReportTable";
import { facilityRows, shareTable } from "../report";
import type { TableData } from "../export";
import type { Bar } from "../selectors";
import { PageGate } from "../PageGate";
import { Heatmap } from "../charts/Heatmap";
import { RankedBars } from "../charts/RankedBars";
import { FACILITIES } from "../tokens";
import { int, pct, plural } from "../format";
import {
  activeFacilities,
  applyFilters,
  facilityTotal,
  inWindow,
  measure,
  total,
} from "../selectors";
import { isPartial } from "../store";
import {
  coverage,
  isCareGap,
  ruleLabel,
  suggestionLabel,
  tally,
  topOf,
  type QualityCube,
  type QualityEvent,
} from "../insights";

export function Quality(p: PageProps) {
  return (
    <PageGate
      load={p.quality}
      what="quality figures"
      source="nd_quality_cube"
      onRetry={p.onRetryPage}
    >
      {(q) => <QualityBody {...p} q={q} />}
    </PageGate>
  );
}

function QualityBody({ q, now, flow, filters: f, dispatch }: PageProps & { q: QualityCube }) {
  const facs = activeFacilities(f);
  const day = applyFilters(q.rows, f);
  const rows = day.filter((r) => r.h < f.win);
  const of = (t: QualityEvent["t"], from = rows) => from.filter((r) => r.t === t);
  const count = (from: QualityEvent[]) => total(from, (r) => r.n);

  const alerts = of("alert");
  const gaps = rows.filter((r) => r.t === "cds" && isCareGap(r.k));
  // Waiting is a state, not an event of the window: every open alert counts, however old. Only the alerts of the last
  // 24 hours carry a department and payer, so with one of those filters the count is limited to them, and says so.
  const partial = isPartial(f);
  const waiting = partial
    ? total(of("alert", day), (r) => r.open)
    : facilityTotal(now.alerts, f, (a) => a.open);
  const gapsOpen = total(
    of("cds", day).filter((r) => isCareGap(r.k)),
    (r) => r.open,
  );
  const period = {
    alert: coverage(q.since.alert, q.as_of, f.win),
    cds: coverage(q.since.cds, q.as_of, f.win),
    lab: coverage(q.since.lab, q.as_of, f.win),
  };
  const none = "none recorded yet";

  const byRule = tally(
    alerts,
    (r) => r.k,
    (r) => r.n,
  );
  const cell = new Map<string, number>();
  const everywhere = applyFilters(q.rows, f, "fac").filter((r) => r.t === "alert" && r.h < f.win);
  for (const r of everywhere) cell.set(`${r.k}|${r.fac}`, (cell.get(`${r.k}|${r.fac}`) ?? 0) + r.n);
  const rules = tally(
    everywhere,
    (r) => r.k,
    (r) => r.n,
  ).map((b) => b.key);

  const matched = tally(
    applyFilters(q.cohorts, f),
    (r) => r.k,
    (r) => r.n,
  );
  const cohorts = matched.slice(0, 12);
  const suggested = tally(
    of("cds"),
    (r) => r.k,
    (r) => r.n,
  );

  const flows = inWindow(applyFilters(flow.rows, f), f.win);
  const [r69, inv] = [measure(flows, "r69"), measure(flows, "inv")];
  const flowsAll = inWindow(applyFilters(flow.rows, f, "fac"), f.win);
  const rates = FACILITIES.map((x) => {
    const mine = flowsAll.filter((r) => r.fac === x.name);
    return { ...x, r69: measure(mine, "r69"), inv: measure(mine, "inv") };
  })
    .filter((x) => x.inv > 0)
    .sort((a, b) => b.r69 / b.inv - a.r69 / a.inv);

  const ruleTable = shareTable("Rule", "Alerts", byRule, ruleLabel);
  const where: TableData = {
    head: ["Rule", ...FACILITIES.map((x) => x.name), "Total"],
    rows: rules.map((k) => {
      const n = FACILITIES.map((x) => cell.get(`${k}|${x.name}`) ?? 0);
      return [ruleLabel(k), ...n, n.reduce((a, b) => a + b, 0)];
    }),
  };
  const cohortTable = (bars: Bar[]): TableData => ({
    head: ["Value set", "Patients"],
    rows: bars.map((b) => [b.key, b.value]),
  });
  const suggestedTable = shareTable("Suggestion", "Times", suggested, suggestionLabel);
  const rateTable: TableData = {
    head: ["Facility", "Rate", "Coded R69", "Invoices"],
    rows: rates.map((x) => [x.name, pct(x.r69, x.inv), x.r69, x.inv]),
  };

  const openAlerts: TableData = {
    head: [
      "Facility",
      "Waiting now",
      `Raised, ${coverage(now.since?.alert, now.as_of, 24) ?? "none yet"}`,
    ],
    rows: FACILITIES.map((x) => {
      const a = now.alerts.find((r) => r.fac === x.name);
      return [x.name, a?.open ?? 0, a?.raised_24h ?? 0];
    }),
  };

  if (f.view === "visuals")
    return (
      <div className="grid grid-cols-12 gap-3">
        <ChartCard
          title="Alerts by rule"
          sub={period.alert ? `Raised ${period.alert}` : "No alert recorded yet"}
          className="col-span-12 min-[1100px]:col-span-5"
          table={ruleTable}
        >
          <RankedBars
            items={byRule}
            label={ruleLabel}
            unit="alerts"
            roomy
            labelWidth={190}
            empty="No safety alert in this selection. The safety alerts engine writes one when a rule matches a patient."
          />
        </ChartCard>

        <ChartCard
          title="Where alerts fire"
          sub="Rule by facility. Select a facility to filter the page."
          className="col-span-12 min-[1100px]:col-span-7"
          table={where}
        >
          {rules.length ? (
            <Heatmap
              rows={rules.map((k) => ({ key: k, label: ruleLabel(k) }))}
              columns={FACILITIES.map((x) => ({
                key: x.name,
                head: (
                  <button
                    type="button"
                    onClick={() => dispatch({ type: "focusFacility", key: x.key })}
                    aria-pressed={!!f.fac?.includes(x.key)}
                    aria-label={`${x.name}. Filter the page`}
                    title={x.name}
                    className="w-full truncate rounded hover:bg-nd-hover"
                  >
                    {x.short}
                  </button>
                ),
              }))}
              value={(k, name) => cell.get(`${k}|${name}`) ?? 0}
              cellTitle={(k, name, v) => `${ruleLabel(k)} at ${name}: ${plural(v, "alert")}`}
              dimColumn={(name) => !facs.some((x) => x.name === name)}
              numbers
              labelWidth={190}
              rowHeight={27}
            />
          ) : (
            <EmptyChart />
          )}
        </ChartCard>

        <ChartCard
          title="Condition cohorts"
          sub={`${topOf(cohorts.length, matched.length)}Admitted patients matched by a published value set, now. A patient can be in several.`}
          className="col-span-12 min-[1100px]:col-span-5"
          table={cohortTable(cohorts)}
        >
          <RankedBars
            items={cohorts}
            unit="admitted patients"
            labelWidth={215}
            empty="No current patient in this selection matches a published SNOMED CT value set."
          />
        </ChartCard>

        <ChartCard
          title="Order sets and care gaps suggested"
          sub={period.cds ? `Decision support, ${period.cds}` : "No suggestion recorded yet"}
          className="col-span-12 min-[1100px]:col-span-4"
          table={suggestedTable}
        >
          <RankedBars
            items={suggested}
            label={suggestionLabel}
            unit="suggestions"
            roomy
            labelWidth={190}
            empty="Nothing suggested in this selection. The order set watcher suggests one when a diagnosis is in its value set."
          />
        </ChartCard>

        <ChartCard
          title="Unspecified diagnosis rate"
          sub={`Share of invoices coded R69, last ${f.win} hours`}
          className="col-span-12 min-[1100px]:col-span-3"
          table={rateTable}
        >
          <RankedBars
            items={rates.map((x) => ({ key: x.key, value: (100 * x.r69) / x.inv }))}
            label={(k) => FACILITIES.find((x) => x.key === k)!.short}
            color={(k) => FACILITIES.find((x) => x.key === k)!.color}
            format={(v) => `${Math.round(v)}%`}
            unit="of invoices"
            roomy
            selected={f.fac?.length === 1 ? f.fac[0] : null}
            onSelect={(k) =>
              dispatch({ type: "focusFacility", key: FACILITIES.find((x) => x.key === k)!.key })
            }
            labelWidth={82}
          />
        </ChartCard>
      </div>
    );

  const byKey = facilityRows(f, dispatch);
  return (
    <div className="grid grid-cols-12 gap-3">
      <KpiGroup>
        <KpiCard label="Safety alerts" value={int(count(alerts))} note={period.alert ?? none} />
        <KpiCard
          label="Waiting for review, now"
          value={int(waiting)}
          note={partial ? "raised in the last 24 hours" : "usually decided in a minute"}
        />
        <KpiCard
          label="Medications stopped"
          value={int(count(of("stopped")))}
          note={period.alert ? `by a safety alert, ${period.alert}` : none}
        />
        <KpiCard
          label="Care gaps found"
          value={int(count(gaps))}
          note={
            period.cds ? `${period.cds}; ${int(gapsOpen)} still open on current patients` : none
          }
        />
        <KpiCard
          label="Critical lab results"
          value={int(count(of("critical")))}
          note={period.lab ?? "no lab result recorded yet"}
        />
        <KpiCard
          label="Unspecified diagnosis"
          value={pct(r69, inv)}
          note={`${int(r69)} of ${plural(inv, "invoice")}, ${f.win} hours`}
        />
      </KpiGroup>

      <TableGrid>
        <ReportTable
          title="Alerts by rule"
          sub={period.alert ? `Raised ${period.alert}` : "No alert recorded yet"}
          table={ruleTable}
          bars={[1]}
          empty="No safety alert in this selection. The safety alerts engine writes one when a rule matches a patient."
        />
        <ReportTable
          title="Open alerts"
          sub="Waiting for review now, and raised by facility"
          tag={partial && "Facility filter only"}
          table={openAlerts}
          row={(i) => byKey(FACILITIES[i].key)}
        />
        <ReportTable title="Where alerts fire" sub="Alerts by rule and facility" table={where} />
        <ReportTable
          title="Order sets and care gaps suggested"
          sub={period.cds ? `Decision support, ${period.cds}` : "No suggestion recorded yet"}
          table={suggestedTable}
          bars={[1]}
          empty="Nothing suggested in this selection. The order set watcher suggests one when a diagnosis is in its value set."
        />
        <ReportTable
          title="Condition cohorts"
          sub="Admitted patients matched by a published value set, now. A patient can be in several."
          table={cohortTable(matched)}
          bars={[1]}
          empty="No current patient in this selection matches a published SNOMED CT value set."
        />
        <ReportTable
          title="Unspecified diagnosis rate"
          sub={`Share of invoices coded R69, last ${f.win} hours. Select a facility to filter.`}
          table={rateTable}
          bars={[1]}
          row={(i) => byKey(rates[i].key)}
        />
      </TableGrid>
    </div>
  );
}
