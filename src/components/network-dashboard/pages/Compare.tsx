import type { PageProps } from "../DashboardView";
import { ChartCard, EmptyChart, Swatch } from "../ChartCard";
import { Sparkline } from "../charts/Sparkline";
import { FACILITIES } from "../tokens";
import { hourMark, pct } from "../format";
import { isPartial } from "../store";
import { facilityStats, inWindow, measure } from "../selectors";
import { compareMeasures, coverage, rangeRows, type RangeRow } from "../insights";
import { PressureMap } from "../charts/PressureMap";

/** One facility against the network. The facility filter picks it, so the choice travels with the link. */
export function Compare({ now, flow, census, censusFailed, filters: f, dispatch }: PageProps) {
  const focus = f.fac?.[0] ?? FACILITIES[0].key;
  const me = FACILITIES.find((x) => x.key === focus)!;
  const pick = (key: typeof focus) => {
    if (key !== focus || f.fac?.length !== 1) dispatch({ type: "focusFacility", key });
  };
  const stats = facilityStats(now, flow, f.win);
  const inWin = inWindow(flow.rows, f.win);
  const measures = compareMeasures(
    f.win,
    (name) => now.alerts.find((a) => a.fac === name)?.raised_24h ?? 0,
    (name) =>
      measure(
        inWin.filter((r) => r.fac === name),
        "recall",
      ),
    coverage(now.since?.alert, now.as_of, 24) ?? undefined,
  );
  const rows = rangeRows(stats, measures, focus);

  return (
    <div className="grid grid-cols-12 gap-3">
      <div className="col-span-12 flex flex-wrap items-center gap-2.5 text-nd-ink-2">
        <span id="nd-compare">Compare</span>
        <div
          role="group"
          aria-labelledby="nd-compare"
          className="inline-flex h-8 max-w-full overflow-x-auto rounded-md border border-nd-line bg-nd-card"
        >
          {FACILITIES.map((x) => (
            <button
              key={x.key}
              type="button"
              aria-pressed={x.key === focus}
              onClick={() => pick(x.key)}
              className="inline-flex flex-none items-center gap-1.5 whitespace-nowrap border-r border-nd-line px-2.5 text-[12.5px] font-medium -outline-offset-2 last:border-0 hover:bg-nd-hover aria-pressed:bg-nd-mark-soft aria-pressed:font-semibold aria-pressed:text-nd-ink"
            >
              <Swatch color={x.color} />
              {x.name}
            </button>
          ))}
        </div>
        <span>with the other four facilities</span>
        {isPartial(f) && (
          <span className="rounded bg-warning-soft px-1.5 py-px text-[11px] text-nd-watch">
            Department and payer filters do not apply here
          </span>
        )}
      </div>

      <ChartCard
        title={`${me.name} against the network`}
        sub={`Each row runs from the lowest facility to the highest; the tick is the facility average, where each of the five counts the same. Differences are from that average, in percentage points (pts) for shares. Flow and billing cover the last ${f.win} hours.`}
        className="col-span-12 min-[1100px]:col-span-7"
        table={{
          head: ["Measure", ...FACILITIES.map((x) => x.name), "Facility average"],
          rows: rows.map((r) => [
            r.label,
            ...FACILITIES.map((x) => r.at.find((a) => a.key === x.key)?.text ?? "n/a"),
            r.meanText,
          ]),
        }}
      >
        <ul className="space-y-[27px] py-3" aria-hidden>
          {rows.map((r) => (
            <RangeStrip key={r.label} row={r} focus={focus} />
          ))}
        </ul>
      </ChartCard>

      <ChartCard
        title="Pressure map"
        sub="Bed occupancy against patients past target discharge, now"
        className="col-span-12 min-[1100px]:col-span-5"
        table={{
          head: ["Facility", "Occupancy", "Past target"],
          rows: stats.map((s) => [s.name, pct(s.census, s.beds), pct(s.late, s.census)]),
        }}
      >
        <PressureMap stats={stats} focus={focus} onSelect={pick} />
      </ChartCard>

      <div className="col-span-12 grid grid-cols-1 gap-3 min-[640px]:grid-cols-2 min-[1100px]:grid-cols-5">
        {FACILITIES.map((x) => {
          const n = census?.series.find((s) => s.fac === x.name)?.n ?? [];
          return (
            <ChartCard
              key={x.key}
              title={x.name}
              sub={x.specialty}
              style={
                x.key === focus
                  ? { borderColor: x.color, boxShadow: `0 0 0 1px ${x.color}` }
                  : undefined
              }
              table={
                census && {
                  head: ["Time (UTC)", "Patients in a bed"],
                  rows: n
                    .map((v, h) => [h ? `${hourMark(census.as_of, h)}, ${h}h ago` : "now", v])
                    .reverse(),
                }
              }
            >
              {n.length > 1 ? (
                <>
                  <p className="text-xs text-nd-ink-2">Census, last 28 hours</p>
                  <Sparkline values={[...n].reverse()} color={x.color} />
                  <p className="mt-2 flex justify-between text-nd-ink-2">
                    <span>
                      Low {Math.min(...n)}, high {Math.max(...n)}
                    </span>
                    <b className="font-semibold text-nd-ink">{n[0]} now</b>
                  </p>
                </>
              ) : (
                <EmptyChart>
                  {censusFailed
                    ? "The census could not be loaded. Retrying."
                    : census
                      ? "No census for this facility."
                      : "Loading census…"}
                </EmptyChart>
              )}
            </ChartCard>
          );
        })}
      </div>
    </div>
  );
}

function RangeStrip({ row, focus }: { row: RangeRow; focus: string }) {
  // The focus is drawn last, on top of a facility with the same value.
  const dots = [...row.at].sort((a, b) => Number(a.key === focus) - Number(b.key === focus));
  return (
    <li className="grid grid-cols-[1fr_64px_58px] items-center gap-x-3 gap-y-1 text-xs sm:grid-cols-[142px_1fr_64px_58px]">
      <span className="truncate" title={row.label}>
        {row.label}
      </span>
      <span className="relative order-last col-span-3 mx-2 block h-4 sm:order-none sm:col-span-1">
        <i className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded bg-nd-line" />
        <i
          title={`Facility average: ${row.meanText}`}
          className="absolute inset-y-0 w-[1.5px] -translate-x-1/2 bg-nd-ink-2"
          style={{ left: `${100 * row.mean}%` }}
        />
        {dots.map((d) => (
          <i
            key={d.key}
            title={`${d.name}: ${d.text}`}
            className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-nd-card ${d.key === focus ? "h-[18px] w-[18px]" : "h-3 w-3"}`}
            style={{ left: `${100 * d.x}%`, background: d.color }}
          />
        ))}
      </span>
      <b className="text-[13px] font-semibold tabular-nums">{row.value}</b>
      <span className="text-right tabular-nums text-nd-ink-2">{row.diff}</span>
    </li>
  );
}
