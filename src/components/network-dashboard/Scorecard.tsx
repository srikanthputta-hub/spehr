import type { FacilityKey } from "@/lib/network-dashboard-search";
import type { FacilityStats } from "./selectors";
import { facilityLevel, LEVEL_LABEL } from "./thresholds";
import { money, type TableData } from "./export";
import { LevelPill } from "./AttentionList";
import { Swatch } from "./ChartCard";
import { int, pct, usd } from "./format";

/** A number with a bar behind its size, right aligned. */
export function Cell({ share, children }: { share: number; children: string }) {
  return (
    <div className="flex items-center justify-end gap-2">
      <span
        className="h-1.5 w-[72px] flex-none overflow-hidden rounded bg-nd-mark-soft"
        aria-hidden
      >
        <i
          className="block h-full rounded bg-nd-mark"
          style={{ width: `${100 * Math.min(1, share || 0)}%` }}
        />
      </span>
      <span className="min-w-[52px]">{children}</span>
    </div>
  );
}

const HEAD = [
  "Facility",
  "Status",
  "Occupancy",
  "Admissions",
  "Discharges",
  "Average stay",
  "Past target discharge",
  "Billed",
  "Per discharge",
  "Unspecified diagnosis",
];

const ranked = (stats: FacilityStats[]) => [...stats].sort((a, b) => b.lateShare - a.lateShare);

export const scorecardTable = (stats: FacilityStats[]): TableData => ({
  head: HEAD.map((h) =>
    h === "Average stay"
      ? "Average stay (hours)"
      : h === "Billed" || h === "Per discharge"
        ? `${h} (USD)`
        : h,
  ),
  rows: ranked(stats).map((s) => [
    s.name,
    LEVEL_LABEL[facilityLevel(s)],
    pct(s.census, s.beds),
    s.admissions,
    s.discharges,
    s.avgStay === null ? "n/a" : s.avgStay.toFixed(1),
    `${s.late} of ${s.census}`,
    money(s.billed),
    s.invoices ? money(s.billed / s.invoices) : "n/a",
    pct(s.r69, s.invoices),
  ]),
});

export function Scorecard({
  stats,
  active,
  onSelect,
}: {
  stats: FacilityStats[];
  active: FacilityKey[] | null;
  onSelect: (key: FacilityKey) => void;
}) {
  const maxAdm = Math.max(1, ...stats.map((s) => s.admissions));
  const maxBill = Math.max(1, ...stats.map((s) => s.billed));
  const td = "border-b border-nd-line px-2.5 py-[7px] text-right";
  return (
    <div
      className="overflow-x-auto"
      tabIndex={0}
      role="region"
      aria-label="Facility scorecard table"
    >
      <table className="w-full text-[12.5px] tabular-nums">
        <thead>
          <tr>
            {HEAD.map((h, i) => (
              <th
                key={h}
                scope="col"
                className={`whitespace-nowrap border-b border-nd-line-2 px-2.5 py-1.5 text-xs font-medium text-nd-ink-2 ${i ? "text-right" : "pl-0 text-left"}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ranked(stats).map((s) => (
            <tr
              key={s.key}
              onClick={() => onSelect(s.key)}
              className={`cursor-pointer hover:bg-nd-hover [&:last-child>*]:border-0 ${active && !active.includes(s.key) ? "opacity-30" : ""}`}
            >
              <th
                scope="row"
                className="border-b border-nd-line py-[7px] pr-2.5 text-left font-medium"
              >
                <button
                  type="button"
                  aria-pressed={!!active?.includes(s.key)}
                  aria-label={`${s.name}. Filter the page`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(s.key);
                  }}
                  className="inline-flex items-center gap-2 whitespace-nowrap rounded"
                >
                  <Swatch color={s.color} />
                  {s.name}
                </button>
              </th>
              <td className={td}>
                <LevelPill level={facilityLevel(s)} />
              </td>
              <td className={td}>
                <Cell share={s.occupancy}>{pct(s.census, s.beds)}</Cell>
              </td>
              <td className={td}>
                <Cell share={s.admissions / maxAdm}>{int(s.admissions)}</Cell>
              </td>
              <td className={td}>{int(s.discharges)}</td>
              <td className={td}>{s.avgStay === null ? "n/a" : `${s.avgStay.toFixed(1)} h`}</td>
              <td className={td}>
                <Cell share={s.lateShare}>{`${s.late} of ${s.census}`}</Cell>
              </td>
              <td className={td}>
                <Cell share={s.billed / maxBill}>{usd(s.billed)}</Cell>
              </td>
              <td className={td}>{s.invoices ? usd(s.billed / s.invoices) : "n/a"}</td>
              <td className={td}>{pct(s.r69, s.invoices)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
