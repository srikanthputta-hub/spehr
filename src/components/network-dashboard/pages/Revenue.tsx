import type { PageProps } from "../DashboardView";
import { ChartCard, EmptyChart, Legend } from "../ChartCard";
import { DeltaNote, KpiCard } from "../KpiCard";
import { KpiGroup } from "../KpiGroup";
import { PageGate } from "../PageGate";
import { RankedBars } from "../charts/RankedBars";
import { BilledColumns, Waterfall } from "../charts/finance-charts";
import { hourRange, int, pct, plural, usd } from "../format";
import { money } from "../export";
import { isPartial } from "../store";
import {
  activeFacilities,
  applyFilters,
  delta,
  facilityTotal,
  hourly,
  inWindow,
  measure,
  ranked,
  total,
} from "../selectors";
import {
  averageInvoice,
  billedByHour,
  billSteps,
  inFacilities,
  type RevenueCube,
} from "../insights";

export function Revenue(p: PageProps) {
  return (
    <PageGate
      load={p.revenue}
      what="revenue figures"
      source="nd_revenue_cube"
      onRetry={p.onRetryPage}
    >
      {(r) => <RevenueBody {...p} r={r} />}
    </PageGate>
  );
}

function RevenueBody({ r, now, flow, filters: f, dispatch }: PageProps & { r: RevenueCube }) {
  const facs = activeFacilities(f);
  const partial = isPartial(f);
  const facTag = partial && "Facility filter only";
  const last = `last ${f.win}h`;
  const day = applyFilters(flow.rows, f);
  const rows = inWindow(day, f.win);
  const windowed = (skip: "dept" | "payer") => inWindow(applyFilters(flow.rows, f, skip), f.win);

  const billed = measure(rows, "billed");
  const invoices = measure(rows, "inv");
  const billedHourly = hourly(rows, f.win, "billed");
  const invHourly = hourly(rows, f.win, "inv");
  const averages = billedHourly
    .map((v, i) => (invHourly[i] ? v / invHourly[i] : null))
    .filter((v) => v !== null);

  const paid = inFacilities(r.paid, f);
  const payments = total(paid, (x) => x[`n${f.win}`]);
  // Same window as the payments. Left out if the database does not report it for this window yet.
  const auto = paid.every((x) => x[`auto${f.win}`] !== undefined)
    ? total(paid, (x) => x[`auto${f.win}`])
    : null;

  const points = billedByHour(rows, f.win);
  const payers = ranked(windowed("payer"), "payer", "billed");
  const departments = averageInvoice(windowed("dept"));
  const steps = billSteps(inFacilities(r.charges, f), f.win);
  const sum = steps.find((s) => s.last)?.value ?? 0;

  return (
    <div className="grid grid-cols-12 gap-3">
      <KpiGroup>
        <KpiCard
          label={`Billed, ${last}`}
          value={usd(billed)}
          note={<DeltaNote d={delta(day, f.win, "billed")} good="up" />}
          spark={billedHourly}
        />
        <KpiCard
          label={`Invoices, ${last}`}
          value={int(invoices)}
          note={<DeltaNote d={delta(day, f.win, "inv")} />}
          spark={invHourly}
        />
        <KpiCard
          label="Average invoice"
          value={invoices ? usd(billed / invoices) : "n/a"}
          note={<DeltaNote d={delta(day, f.win, "billed", "inv")} good="up" />}
          spark={averages}
        />
        <KpiCard
          label={`Collected, ${last}`}
          value={usd(total(paid, (x) => Number(x[`a${f.win}`])))}
          note={
            partial
              ? "All departments and payers"
              : plural(payments, "payment") +
                (!payments || auto === null
                  ? ""
                  : auto === payments
                    ? ", all automatic"
                    : `, ${pct(auto, payments)} automatic`)
          }
        />
        <KpiCard
          label="Open receivables, now"
          value={usd(facilityTotal(now.ar, f, (x) => x.amt))}
          note={
            partial
              ? "All departments and payers"
              : plural(
                  facilityTotal(now.ar, f, (x) => x.n),
                  "invoice",
                )
          }
        />
        <KpiCard
          label="Issue to payment"
          value={r.median_hours_to_pay === null ? "n/a" : r.median_hours_to_pay.toFixed(1)}
          unit={r.median_hours_to_pay === null ? undefined : "hours"}
          tag="Network only"
          note="24h median, auto-pay rule"
        />
      </KpiGroup>

      <ChartCard
        title="Billed by hour"
        sub="By hour of discharge, stacked by facility. Times in UTC."
        className="col-span-12 min-[1100px]:col-span-8"
        table={{
          head: ["Hour", ...facs.map((x) => `${x.name} (USD)`), "Total (USD)"],
          rows: points.map((p) => [
            hourRange(flow.as_of, p.h),
            ...facs.map((x) => money(p[x.key])),
            money(p.total),
          ]),
        }}
      >
        {billed > 0 ? (
          <div className="flex h-full flex-col">
            <Legend items={facs.map((x) => ({ label: x.name, color: x.color }))} />
            <BilledColumns points={points} facilities={facs} asOf={flow.as_of} />
          </div>
        ) : (
          <EmptyChart />
        )}
      </ChartCard>

      <ChartCard
        title="Billed by payer"
        sub="Select a bar to filter the page."
        className="col-span-12 min-[1100px]:col-span-4"
        table={{
          head: ["Payer", "Billed (USD)"],
          rows: payers.map((b) => [b.key, money(b.value)]),
        }}
      >
        <RankedBars
          items={payers}
          selected={f.payer}
          onSelect={(payer) => dispatch({ type: "payer", payer })}
          unit="billed"
          roomy
          format={usd}
          labelWidth={150}
          valueWidth={54}
        />
      </ChartCard>

      <ChartCard
        title="How the bill builds up"
        sub={`Charge lines on the invoices of the last ${f.win} hours, then tax`}
        tag={facTag}
        className="col-span-12 min-[1100px]:col-span-7"
        table={{
          head: ["Charge", "Amount (USD)", "Share"],
          rows: steps.map((s) => [s.label, money(s.value), pct(s.value, sum)]),
        }}
      >
        {steps.length ? (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Bill chart">
            <div className="min-w-[580px]">
              <Waterfall steps={steps} />
            </div>
          </div>
        ) : (
          <EmptyChart>
            No charge line in this selection. The billing worker writes them at discharge.
          </EmptyChart>
        )}
      </ChartCard>

      <ChartCard
        title="Average invoice by department"
        sub="Departments with 5 or more invoices. Select a bar to filter the page."
        className="col-span-12 min-[1100px]:col-span-5"
        table={{
          head: ["Department", "Average invoice (USD)"],
          rows: departments.map((b) => [b.key, money(b.value)]),
        }}
      >
        <RankedBars
          items={departments}
          selected={f.dept}
          onSelect={(dept) => dispatch({ type: "dept", dept })}
          unit="average invoice"
          format={usd}
          valueWidth={54}
          empty="No department has 5 invoices in this selection. Widen the time window or clear a filter."
        />
      </ChartCard>
    </div>
  );
}
