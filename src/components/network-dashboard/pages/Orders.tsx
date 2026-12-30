import type { PageProps } from "../DashboardView";
import { ChartCard, EmptyChart, Legend } from "../ChartCard";
import { KpiCard } from "../KpiCard";
import { KpiGroup } from "../KpiGroup";
import { PageGate } from "../PageGate";
import { ReportTable, TableGrid } from "../ReportTable";
import { facilityRows, shareTable } from "../report";
import type { TableData } from "../export";
import { StackedColumns } from "../charts/time-charts";
import { RankedBars } from "../charts/RankedBars";
import { FACILITIES, OTHER } from "../tokens";
import { int, pct, plural } from "../format";
import { isPartial } from "../store";
import { activeFacilities, applyFilters, inWindow, measure, total } from "../selectors";
import {
  coverage,
  duration,
  FLAGS,
  inFacilities,
  modalityLabel,
  tally,
  topWithOther,
  type Flag,
  type OrderRow,
  type OrdersCube,
} from "../insights";

const FLAG: Record<Flag, { label: string; color: string }> = {
  normal: { label: "Normal", color: "var(--nd-mark-soft)" },
  low: { label: "Low", color: "var(--nd-out)" },
  high: { label: "High", color: "var(--nd-mark)" },
  critical: { label: "Critical", color: "var(--critical)" },
  unflagged: { label: "No known flag", color: "var(--nd-line-2)" },
};

const MIX = [
  { key: "med", name: "Medications", color: "var(--nd-mark)" },
  { key: "lab", name: "Labs", color: "var(--nd-out)" },
  { key: "rad", name: "Imaging", color: "var(--nd-accent)" },
];
/** Orders of each facility by kind, on the live and the 7 and 30-day page. */
export function OrderMix({
  rows,
  sub,
  link,
  className = "col-span-12 min-[1100px]:col-span-7",
}: {
  rows: { name: string; short: string; med: number; lab: number; rad: number }[];
  sub: string;
  link: string;
  className?: string;
}) {
  const data = rows.map((r) => ({
    label: r.short,
    name: r.name,
    med: r.med,
    lab: r.lab,
    rad: r.rad,
    total: r.med + r.lab + r.rad,
  }));
  return (
    <ChartCard
      title="Order mix by facility"
      link={link}
      sub={sub}
      className={className}
      table={{
        head: ["Facility", ...MIX.map((m) => m.name), "Total"],
        rows: data.map((r) => [r.name, r.med, r.lab, r.rad, r.total]),
      }}
    >
      {data.some((r) => r.total) ? (
        <>
          <Legend items={MIX.map((m) => ({ label: m.name, color: m.color }))} />
          <StackedColumns data={data} series={MIX} unit="orders" wrap />
        </>
      ) : (
        <EmptyChart />
      )}
    </ChartCard>
  );
}
const ITEM = { rad: "Modality", lab: "Test", med: "Drug" };

export function Orders(p: PageProps) {
  return (
    <PageGate load={p.orders} what="order figures" source="nd_orders_cube" onRetry={p.onRetryPage}>
      {(o) => <OrdersBody {...p} o={o} />}
    </PageGate>
  );
}

function OrdersBody({ o, flow, filters: f, dispatch }: PageProps & { o: OrdersCube }) {
  const facs = activeFacilities(f);
  const facTag = isPartial(f) && "Facility filter only";
  const last = `last ${f.win} hours`;
  const windowed = (skip?: "fac") => applyFilters(o.rows, f, skip).filter((r) => r.h < f.win);
  const rows = windowed();
  const all = windowed("fac");
  const sum = (from: OrderRow[], k: "med" | "lab" | "rad" | Flag) => total(from, (r) => r[k]);
  const labs = coverage(o.since.lab, o.as_of, f.win);

  // Every result normally carries a flag, so the fifth one only appears when it is needed.
  const flags = FLAGS.filter((k) => k !== "unflagged" || sum(all, k) > 0);
  const results = flags.map((k) => ({ k, n: sum(rows, k) }));
  const resulted = total(results, (r) => r.n);
  const admissions = inWindow(applyFilters(flow.rows, f, "fac"), f.win);
  const table = FACILITIES.map((x) => {
    const mine = all.filter((r) => r.fac === x.name);
    const adm = measure(
      admissions.filter((r) => r.fac === x.name),
      "adm",
    );
    return {
      ...x,
      med: sum(mine, "med"),
      lab: sum(mine, "lab"),
      rad: sum(mine, "rad"),
      per: adm ? (sum(mine, "med") / adm).toFixed(1) : "n/a",
      flags: flags.map((k) => ({ k, n: sum(mine, k) })),
    };
  });
  const items = (t: "med" | "lab" | "rad") =>
    tally(
      inFacilities(o.items, f).filter((i) => i.t === t),
      (i) => i.k,
      (i) => i[`n${f.win}`],
    );
  const [medTime, radTime] = [duration(o.median_secs.med), duration(o.median_secs.rad)];

  const lists = [
    {
      t: "rad",
      title: "Imaging by modality",
      period: last,
      width: 90,
      empty: "No imaging order in this selection.",
    },
    {
      t: "lab",
      title: "Most ordered labs",
      period: labs ?? "none recorded yet",
      width: 110,
      empty: "No lab order in this selection. Physicians and order sets place them.",
    },
    {
      t: "med",
      title: "Most ordered medications",
      period: last,
      width: 120,
      empty: "No medication order in this selection.",
    },
  ] as const;
  const flagEmpty =
    "No lab result in this selection. Results appear when the simulated lab reports an order.";
  const flagTable: TableData = {
    head: ["Facility", ...flags.map((k) => FLAG[k].label), "Critical share"],
    rows: table.map((r) => [
      r.name,
      ...r.flags.map((x) => x.n),
      pct(
        r.flags.find((x) => x.k === "critical")!.n,
        total(r.flags, (x) => x.n),
      ),
    ]),
  };
  const orderTable: TableData = {
    head: ["Facility", "Medications", "Labs", "Imaging", "Medications per admission"],
    rows: table.map((r) => [r.name, r.med, r.lab, r.rad, r.per]),
  };
  const orderSub = `Medications and imaging, ${last}. Labs, ${labs ?? "none yet"}.`;
  const shownFacilities = table.filter((r) => facs.some((x) => x.key === r.key));

  if (f.view === "visuals")
    return (
      <div className="grid grid-cols-12 gap-2">
        <OrderMix rows={shownFacilities} sub={orderSub} link="Orders by facility" />

        <ChartCard
          title="Lab results by flag"
          sub={labs ? `Results, ${labs}` : "No result recorded yet"}
          className="col-span-12 min-[1100px]:col-span-5"
          table={flagTable}
        >
          {resulted ? (
            <>
              <div className="mb-2 flex h-7 gap-0.5 text-xs font-semibold" aria-hidden>
                {results.map(
                  (r) =>
                    r.n > 0 && (
                      <span
                        key={r.k}
                        title={`${FLAG[r.k].label}: ${plural(r.n, "result")}`}
                        className="flex min-w-0 items-center overflow-hidden rounded pl-2"
                        style={{
                          flex: r.n,
                          background: FLAG[r.k].color,
                          color: r.k === "high" ? "var(--nd-card)" : "var(--nd-ink)",
                        }}
                      >
                        {r.k !== "critical" && r.n / resulted > 0.07 && pct(r.n, resulted)}
                      </span>
                    ),
                )}
              </div>
              <Legend items={flags.map((k) => FLAG[k])} />
              <ul className="mt-3 space-y-1">
                {table.map((r) => {
                  const n = total(r.flags, (x) => x.n);
                  const critical = r.flags.find((x) => x.k === "critical")!.n;
                  return (
                    <li
                      key={r.key}
                      className={facs.some((x) => x.key === r.key) ? "" : "opacity-30"}
                    >
                      <button
                        type="button"
                        onClick={() => dispatch({ type: "focusFacility", key: r.key })}
                        aria-pressed={!!f.fac?.includes(r.key)}
                        aria-label={`${r.short} ${critical} critical of ${plural(n, "result")}. Filter the page`}
                        className="grid w-full grid-cols-[88px_1fr_66px] items-center gap-2.5 rounded py-1.5 text-left text-xs hover:bg-nd-hover"
                      >
                        <span className="truncate">{r.short}</span>{" "}
                        <span className="flex h-4 gap-0.5">
                          {r.flags.map(
                            (x) =>
                              x.n > 0 && (
                                <i
                                  key={x.k}
                                  title={`${FLAG[x.k].label}: ${x.n}`}
                                  className="rounded-[2px]"
                                  style={{ flex: x.n, background: FLAG[x.k].color }}
                                />
                              ),
                          )}
                        </span>
                        <span className="text-right tabular-nums text-nd-ink-2">
                          {critical} critical
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <EmptyChart>{flagEmpty}</EmptyChart>
          )}
        </ChartCard>

        {lists.map(({ t, title, period, width, empty }) => {
          const bars = topWithOther(items(t));
          const cut = bars.some((b) => b.key === OTHER);
          return (
            <ChartCard
              key={t}
              title={title}
              sub={
                period.charAt(0).toUpperCase() +
                period.slice(1) +
                (cut ? ". Top 10, all others together as Other." : "")
              }
              tag={facTag}
              className="col-span-12 min-[1100px]:col-span-4"
              table={shareTable(ITEM[t], "Orders", bars, modalityLabel)}
            >
              <RankedBars
                items={bars}
                label={t === "rad" ? modalityLabel : undefined}
                unit="orders"
                roomy={t === "rad"}
                labelWidth={width}
                empty={empty}
              />
            </ChartCard>
          );
        })}
      </div>
    );

  const byKey = facilityRows(f, dispatch);
  return (
    <div className="grid grid-cols-12 gap-2">
      <KpiGroup>
        <KpiCard label="Medication orders" value={int(sum(rows, "med"))} note={last} />
        <KpiCard
          label="Lab orders"
          value={int(sum(rows, "lab"))}
          note={labs ?? "none recorded yet"}
        />
        <KpiCard label="Imaging orders" value={int(sum(rows, "rad"))} note={last} />
        <KpiCard
          label="Medication, order to given"
          {...medTime}
          tag="Network only"
          note="24h median, simulated timing"
        />
        <KpiCard
          label="Imaging, order to report"
          {...radTime}
          tag="Network only"
          note="24h median, simulated timing"
        />
        <KpiCard
          label="Critical results"
          value={int(sum(rows, "critical"))}
          note={
            resulted ? `${pct(sum(rows, "critical"), resulted)} of lab results` : "no lab results"
          }
        />
      </KpiGroup>

      <TableGrid>
        <ReportTable
          title="Orders by facility"
          sub={`${orderSub} Select a facility to filter.`}
          table={orderTable}
          bars={[1, 2, 3]}
          row={(i) => byKey(table[i].key)}
        />
        <ReportTable
          title="Lab results by flag"
          sub={labs ? `Results, ${labs}` : "No result recorded yet"}
          table={resulted ? flagTable : undefined}
          row={(i) => byKey(table[i].key)}
          empty={flagEmpty}
        />
      </TableGrid>
      <TableGrid columns={3}>
        {lists.map(({ t, title, period, empty }) => (
          <ReportTable
            key={t}
            title={title}
            sub={period.charAt(0).toUpperCase() + period.slice(1)}
            tag={facTag}
            table={shareTable(ITEM[t], "Orders", topWithOther(items(t), Infinity), modalityLabel)}
            bars={[1]}
            empty={empty}
          />
        ))}
      </TableGrid>
    </div>
  );
}
