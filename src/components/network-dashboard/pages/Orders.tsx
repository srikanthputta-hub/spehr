import type { PageProps } from "../DashboardView";
import { ChartCard, EmptyChart, Legend, Swatch } from "../ChartCard";
import { KpiCard } from "../KpiCard";
import { KpiGroup } from "../KpiGroup";
import { PageGate } from "../PageGate";
import { Cell } from "../Scorecard";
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
  const max = (k: "med" | "lab" | "rad") => Math.max(1, ...table.map((r) => r[k]));
  const items = (t: "med" | "lab" | "rad") =>
    tally(
      inFacilities(o.items, f).filter((i) => i.t === t),
      (i) => i.k,
      (i) => i[`n${f.win}`],
    );
  const [medTime, radTime] = [duration(o.median_secs.med), duration(o.median_secs.rad)];
  const td = "border-b border-nd-line px-2.5 py-[7px] text-right";

  return (
    <div className="grid grid-cols-12 gap-3">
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
          note="24h median, simulator rule"
        />
        <KpiCard
          label="Imaging, order to report"
          {...radTime}
          tag="Network only"
          note="24h median, simulator rule"
        />
        <KpiCard
          label="Critical results"
          value={int(sum(rows, "critical"))}
          note={
            resulted ? `${pct(sum(rows, "critical"), resulted)} of lab results` : "no lab results"
          }
        />
      </KpiGroup>

      <ChartCard
        title="Orders by facility"
        sub={`Medications and imaging, ${last}. Labs, ${labs ?? "none yet"}. Select a row to filter.`}
        className="col-span-12 min-[1100px]:col-span-7"
        table={{
          head: ["Facility", "Medications", "Labs", "Imaging", "Medications per admission"],
          rows: table.map((r) => [r.name, r.med, r.lab, r.rad, r.per]),
        }}
      >
        <div
          className="overflow-x-auto"
          tabIndex={0}
          role="region"
          aria-label="Orders by facility table"
        >
          <table className="w-full text-[12.5px] tabular-nums">
            <thead>
              <tr>
                {["Facility", "Medications", "Labs", "Imaging", "Medications per admission"].map(
                  (h, i) => (
                    <th
                      key={h}
                      scope="col"
                      className={`${i === 4 ? "min-w-[108px]" : "whitespace-nowrap"} border-b border-nd-line-2 px-2.5 py-1.5 text-xs font-medium text-nd-ink-2 ${i ? "text-right" : "pl-0 text-left"}`}
                    >
                      {h}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {table.map((r) => (
                <tr
                  key={r.key}
                  onClick={() => dispatch({ type: "focusFacility", key: r.key })}
                  className={`cursor-pointer hover:bg-nd-hover [&:last-child>*]:border-0 ${facs.some((x) => x.key === r.key) ? "" : "opacity-30"}`}
                >
                  <th
                    scope="row"
                    className="border-b border-nd-line py-[7px] pr-2.5 text-left font-medium"
                  >
                    <button
                      type="button"
                      aria-pressed={!!f.fac?.includes(r.key)}
                      aria-label={`${r.name}. Filter the page`}
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch({ type: "focusFacility", key: r.key });
                      }}
                      className="inline-flex items-center gap-2 whitespace-nowrap rounded"
                    >
                      <Swatch color={r.color} />
                      {r.name}
                    </button>
                  </th>
                  {(["med", "lab", "rad"] as const).map((k) => (
                    <td key={k} className={td}>
                      <Cell share={r[k] / max(k)}>{int(r[k])}</Cell>
                    </td>
                  ))}
                  <td className={td}>{r.per}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ChartCard>

      <ChartCard
        title="Lab results by flag"
        sub={labs ? `Results, ${labs}` : "No result recorded yet"}
        className="col-span-12 min-[1100px]:col-span-5"
        table={{
          head: ["Facility", ...flags.map((k) => FLAG[k].label)],
          rows: table.map((r) => [r.name, ...r.flags.map((x) => x.n)]),
        }}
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
                  <li key={r.key} className={facs.some((x) => x.key === r.key) ? "" : "opacity-30"}>
                    <button
                      type="button"
                      onClick={() => dispatch({ type: "focusFacility", key: r.key })}
                      aria-pressed={!!f.fac?.includes(r.key)}
                      aria-label={`${r.name}, ${plural(n, "result")}, ${critical} critical. Filter the page`}
                      className="grid w-full grid-cols-[88px_1fr_66px] items-center gap-2.5 rounded py-0.5 text-left text-xs hover:bg-nd-hover"
                    >
                      <span className="truncate">{r.short}</span>
                      <span className="flex h-2.5 gap-0.5">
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
          <EmptyChart>
            No lab result in this selection. Results appear when the lab simulator reports an order.
          </EmptyChart>
        )}
      </ChartCard>

      {(
        [
          ["rad", "Imaging by modality", last, 90, "No imaging order in this selection."],
          [
            "lab",
            "Most ordered labs",
            labs ?? "none recorded yet",
            110,
            "No lab order in this selection. Physicians and order sets place them.",
          ],
          ["med", "Most ordered medications", last, 120, "No medication order in this selection."],
        ] as const
      ).map(([t, title, period, width, empty]) => {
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
            table={{
              head: [t === "rad" ? "Modality" : t === "lab" ? "Test" : "Drug", "Orders"],
              rows: bars.map((b) => [modalityLabel(b.key), b.value]),
            }}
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
}
