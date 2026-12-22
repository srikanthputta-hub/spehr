import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { FacilityInfo } from "../tokens";
import type { CensusPoint } from "../selectors";
import { dayLabel, hourMark, hourRange, int } from "../format";

const tick = { fontSize: 11, fill: "var(--nd-ink-2)" } as const;
export const axis = { tick, tickLine: false, axisLine: false } as const;
export const grid = <CartesianGrid vertical={false} stroke="var(--nd-line)" />;

type TipRow = { label: string; value: string; color?: string };
function Tip({ head, rows }: { head: string; rows: TipRow[] }) {
  return (
    <div className="min-w-32 rounded-md border border-nd-line-2 bg-nd-card px-3 py-2 text-xs text-nd-ink shadow-lg">
      <div className="mb-1 text-nd-ink-2">{head}</div>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2">
          <i className="h-[3px] w-2.5 rounded" style={{ background: r.color ?? "transparent" }} />
          <b className="min-w-8 font-semibold tabular-nums">{r.value}</b>
          {r.label}
        </div>
      ))}
    </div>
  );
}
/* eslint-disable @typescript-eslint/no-explicit-any -- recharts hands tooltips an untyped payload */
export const tooltip = (render: (p: any) => { head: string; rows: TipRow[] }) => (
  <Tooltip
    isAnimationActive={false}
    cursor={{
      stroke: "var(--nd-ink-2)",
      strokeWidth: 1,
      fill: "var(--nd-hover)",
      fillOpacity: 0.5,
    }}
    content={({ active, payload }: any) =>
      active && payload?.length ? <Tip {...render(payload[0].payload)} /> : null
    }
  />
);
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Height of a chart tile in the Visuals view. */
export const TILE = 320;

/** `grow` lets the chart fill a card stretched by its neighbour; the inner box is absolute so it can shrink again. */
export const Frame = ({
  height,
  grow = false,
  children,
}: {
  height: number;
  grow?: boolean;
  children: React.ReactElement;
}) => (
  <div className={`relative ${grow ? "flex-1" : ""}`} style={{ minHeight: height }}>
    <div className="absolute inset-0">
      <ResponsiveContainer width="100%" height="100%">
        {children}
      </ResponsiveContainer>
    </div>
  </div>
);

export function CensusArea({
  points,
  facilities,
  beds,
  asOf,
}: {
  points: CensusPoint[];
  facilities: FacilityInfo[];
  beds: number;
  asOf: string;
}) {
  const top = Math.max(beds, ...points.map((p) => p.total));
  return (
    <Frame height={TILE} grow>
      <AreaChart
        data={points}
        margin={{ top: 18, right: 12, bottom: 0, left: 0 }}
        accessibilityLayer
      >
        {grid}
        <XAxis
          dataKey="h"
          {...axis}
          ticks={points.map((p) => p.h).filter((h) => h % 6 === 0)}
          interval={0}
          tickFormatter={(h: number) => hourMark(asOf, h)}
        />
        <YAxis {...axis} width={34} allowDecimals={false} domain={[0, top]} />
        {tooltip((p: CensusPoint) => ({
          head: p.h === 0 ? "Now" : `${hourMark(asOf, p.h)} UTC`,
          rows: [
            { label: "patients in a bed", value: int(p.total) },
            ...[...facilities]
              .reverse()
              .map((f) => ({ label: f.name, value: int(p[f.key]), color: f.color })),
          ],
        }))}
        {facilities.map((f) => (
          <Area
            key={f.key}
            dataKey={f.key}
            stackId="c"
            type="linear"
            fill={f.color}
            fillOpacity={0.78}
            stroke="var(--nd-card)"
            strokeWidth={2}
            isAnimationActive={false}
            activeDot={false}
          />
        ))}
        {beds > 0 && (
          <ReferenceLine
            y={beds}
            stroke="var(--nd-ink-2)"
            strokeWidth={1.5}
            strokeDasharray="6 4"
            label={{
              value: `Beds ${beds}`,
              position: "insideBottomLeft",
              fontSize: 11,
              fontWeight: 600,
              fill: "var(--nd-ink)",
            }}
          />
        )}
      </AreaChart>
    </Frame>
  );
}

export function InOutColumns({
  admissions,
  discharges,
  asOf,
}: {
  admissions: number[];
  discharges: number[];
  asOf: string;
}) {
  const n = admissions.length;
  const data = admissions.map((a, i) => ({ h: n - 1 - i, in: a, out: -discharges[i] }));
  const max = Math.max(4, ...admissions, ...discharges);
  const step = Math.ceil(max / 2);
  return (
    <Frame height={TILE}>
      <BarChart
        data={data}
        stackOffset="sign"
        margin={{ top: 6, right: 4, bottom: 0, left: 0 }}
        barCategoryGap="28%"
        accessibilityLayer
      >
        {grid}
        <XAxis
          dataKey="h"
          {...axis}
          interval={0}
          tickFormatter={(h: number) => (h % (n > 12 ? 6 : 3) === 0 ? hourMark(asOf, h) : "")}
        />
        <YAxis
          {...axis}
          width={30}
          domain={[-2 * step, 2 * step]}
          ticks={[-2 * step, -step, 0, step, 2 * step]}
          tickFormatter={(v: number) => String(Math.abs(v))}
        />
        {tooltip((p: { h: number; in: number; out: number }) => ({
          head: hourRange(asOf, p.h),
          rows: [
            { label: "admissions", value: int(p.in), color: "var(--nd-mark)" },
            { label: "discharges", value: int(-p.out), color: "var(--nd-out)" },
            { label: "net change", value: `${p.in + p.out > 0 ? "+" : ""}${p.in + p.out}` },
          ],
        }))}
        <Bar
          dataKey="in"
          stackId="f"
          fill="var(--nd-mark)"
          radius={[4, 4, 0, 0]}
          maxBarSize={20}
          isAnimationActive={false}
        />
        <Bar
          dataKey="out"
          stackId="f"
          fill="var(--nd-out)"
          radius={[4, 4, 0, 0]}
          maxBarSize={20}
          isAnimationActive={false}
        />
        <ReferenceLine y={0} stroke="var(--nd-line-2)" />
      </BarChart>
    </Frame>
  );
}

/** Axis label with one word per line, so "Advanced imaging" fits under its bar. */
export function WrappedTick({
  x = 0,
  y = 0,
  payload,
}: {
  x?: number;
  y?: number;
  payload?: { value: string };
}) {
  return (
    <text x={x} y={y} textAnchor="middle" fontSize={11} fill="var(--nd-ink-2)">
      {(payload?.value ?? "").split(" ").map((w, i) => (
        <tspan key={w} x={x} dy={i ? 12 : 9}>
          {w}
        </tspan>
      ))}
    </text>
  );
}

export function StackedColumns({
  data,
  series,
  unit,
  head = (label) => label,
  wrap = false,
}: {
  /** `label`, `total` and one number per series key */
  data: Record<string, number | string>[];
  series: { key: string; name: string; color: string }[];
  unit: string;
  /** tooltip title of a column */
  head?: (label: string) => string;
  /** Column labels of several words, one word per line. */
  wrap?: boolean;
}) {
  return (
    <Frame height={TILE}>
      <BarChart
        data={data}
        margin={{ top: 6, right: 4, bottom: 0, left: 0 }}
        barCategoryGap="30%"
        accessibilityLayer
      >
        {grid}
        <XAxis
          dataKey="label"
          {...axis}
          interval={0}
          {...(wrap ? { height: 38, tick: <WrappedTick /> } : {})}
        />
        <YAxis {...axis} width={40} allowDecimals={false} tickFormatter={int} />
        {tooltip((p: Record<string, number | string>) => ({
          head: head(String(p.label)),
          rows: [
            { label: unit, value: int(Number(p.total)) },
            ...[...series]
              .reverse()
              .filter((f) => p[f.key])
              .map((f) => ({ label: f.name, value: int(Number(p[f.key])), color: f.color })),
          ],
        }))}
        {series.map((f) => (
          <Bar
            key={f.key}
            dataKey={f.key}
            stackId="s"
            fill={f.color}
            stroke="var(--nd-card)"
            strokeWidth={1.5}
            maxBarSize={28}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </Frame>
  );
}

export function DailyLine({ days, unit }: { days: { day: string; n: number }[]; unit: string }) {
  return (
    <Frame height={TILE}>
      <LineChart data={days} margin={{ top: 8, right: 10, bottom: 0, left: 0 }} accessibilityLayer>
        {grid}
        <XAxis
          dataKey="day"
          {...axis}
          interval={0}
          ticks={days.map((d) => d.day).filter((d) => d.endsWith("-01"))}
          tickFormatter={dayLabel}
        />
        <YAxis {...axis} width={36} tickFormatter={int} />
        {tooltip((p: { day: string; n: number }) => ({
          head: `${dayLabel(p.day)}, UTC day`,
          rows: [{ label: unit, value: int(p.n), color: "var(--nd-mark)" }],
        }))}
        <Line
          dataKey="n"
          type="linear"
          stroke="var(--nd-mark)"
          strokeWidth={2}
          dot={false}
          isAnimationActive={false}
        />
      </LineChart>
    </Frame>
  );
}
