import type { FacilityKey } from "@/lib/network-dashboard-search";
import type { FacilityStats } from "../selectors";
import { THRESHOLDS } from "../thresholds";
import { pct } from "../format";

const H = 398;
/** Percent axis that starts at the ten below the lowest value and always ends at 100. */
const scale = (values: number[]) => {
  const lo = Math.max(0, Math.min(80, Math.floor(Math.min(...values) * 10 - 0.5) * 10));
  const step = 100 - lo > 50 ? 20 : 10;
  const ticks: number[] = [];
  for (let t = 100; t >= lo; t -= step) ticks.push(t);
  return { lo, ticks, at: (v: number) => (100 * (100 * v - lo)) / (100 - lo) };
};

/** Two shares per facility as labelled points. The dashed lines are the "Act now" limits. */
export function PressureMap({
  stats,
  focus,
  onSelect,
}: {
  stats: FacilityStats[];
  focus: FacilityKey;
  onSelect: (key: FacilityKey) => void;
}) {
  const x = scale(stats.map((s) => s.occupancy));
  const y = scale(stats.map((s) => s.lateShare));
  const limit = "absolute border-dashed border-nd-ink-2 opacity-60";
  return (
    <div className="pb-9 pl-10 pr-4 pt-6 text-[11px] text-nd-ink-2">
      <div className="relative" style={{ height: H - 60 }}>
        {y.ticks.map((t) => (
          <div
            key={t}
            className="absolute inset-x-0 border-t border-nd-line"
            style={{ bottom: `${y.at(t / 100)}%` }}
          >
            <span className="absolute -left-10 -top-2">{t}%</span>
          </div>
        ))}
        {x.ticks.map((t) => (
          <span
            key={t}
            className="absolute top-full mt-1.5 -translate-x-1/2"
            style={{ left: `${x.at(t / 100)}%` }}
          >
            {t}%
          </span>
        ))}
        <span className="absolute right-0 top-full mt-5">Occupancy</span>
        <span className="absolute -top-5 left-0 whitespace-nowrap">Past target</span>
        <i
          title={`Act now: occupancy ${pct(THRESHOLDS.occupancy.act, 1)} or more`}
          className={`${limit} inset-y-0 border-l`}
          style={{ left: `${x.at(THRESHOLDS.occupancy.act)}%` }}
        />
        <i
          title={`Act now: past target above ${pct(THRESHOLDS.pastTarget.act, 1)}`}
          className={`${limit} inset-x-0 border-t`}
          style={{ bottom: `${y.at(THRESHOLDS.pastTarget.act)}%` }}
        />
        {stats
          .filter((s) => s.beds > 0)
          .map((s) => {
            const on = s.key === focus;
            const left = x.at(s.occupancy) > 70;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => onSelect(s.key)}
                aria-pressed={on}
                aria-label={`${s.name}: ${pct(s.census, s.beds)} occupied, ${pct(s.late, s.census)} past target. Compare it`}
                className="absolute z-10 -translate-x-1/2 translate-y-1/2 rounded-full"
                style={{ left: `${x.at(s.occupancy)}%`, bottom: `${y.at(s.lateShare)}%` }}
              >
                <i
                  className={`block rounded-full ring-2 ring-nd-card ${on ? "h-[18px] w-[18px]" : "h-3 w-3"}`}
                  style={{ background: s.color }}
                />
                <span
                  className={`absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-xs text-nd-ink ${left ? "right-full mr-2" : "left-full ml-2"} ${on ? "font-semibold" : ""}`}
                >
                  {s.short}
                </span>
              </button>
            );
          })}
      </div>
    </div>
  );
}
