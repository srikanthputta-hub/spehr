import { Bar, BarChart, Cell, LabelList, XAxis, YAxis } from "recharts";
import type { FacilityInfo } from "../tokens";
import type { HourPoint, Step } from "../insights";
import { hourMark, hourRange, pct, usd } from "../format";
import { axis, Frame, grid, TILE, tooltip, WrappedTick } from "./time-charts";

/** Axis marks at 1, 2, 2.5 or 5 times a power of ten, four to six of them, the last at or above `max`. */
export function niceTicks(max: number): number[] {
  if (!(max > 0)) return [0];
  const unit = 10 ** Math.floor(Math.log10(max / 5));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * unit).find((s) => max / s <= 5)!;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}
const money = (v: number) => (v >= 1000 ? `$${v / 1000}K` : `$${v}`);

export function BilledColumns({
  points,
  facilities,
  asOf,
}: {
  points: HourPoint[];
  facilities: FacilityInfo[];
  asOf: string;
}) {
  return (
    <Frame height={TILE} grow>
      <BarChart
        data={points}
        margin={{ top: 12, right: 4, bottom: 0, left: 0 }}
        barCategoryGap="28%"
        accessibilityLayer
      >
        {grid}
        <XAxis
          dataKey="h"
          {...axis}
          interval={0}
          tickFormatter={(h: number) =>
            h % (points.length > 12 ? 6 : 3) === 0 ? hourMark(asOf, h) : ""
          }
        />
        <YAxis {...axis} width={44} tickFormatter={money} />
        {tooltip((p: HourPoint) => ({
          head: hourRange(asOf, p.h),
          rows: [
            { label: "billed", value: usd(p.total) },
            ...[...facilities]
              .reverse()
              .filter((f) => p[f.key])
              .map((f) => ({ label: f.name, value: usd(p[f.key]), color: f.color })),
          ],
        }))}
        {facilities.map((f) => (
          <Bar
            key={f.key}
            dataKey={f.key}
            stackId="b"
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

/** Each step starts where the one before ended; the last bar is the total. */
export function Waterfall({ steps }: { steps: Step[] }) {
  const total = steps[steps.length - 1].value;
  const ticks = niceTicks(total);
  return (
    <Frame height={TILE}>
      <BarChart
        data={steps}
        margin={{ top: 20, right: 4, bottom: 0, left: 0 }}
        barCategoryGap="30%"
        accessibilityLayer
      >
        {grid}
        <XAxis dataKey="label" {...axis} interval={0} height={38} tick={<WrappedTick />} />
        <YAxis
          {...axis}
          width={48}
          tickFormatter={money}
          ticks={ticks}
          domain={[0, ticks[ticks.length - 1]]}
        />
        {tooltip((s: Step) => ({
          head: s.label,
          rows: [
            { label: s.last ? "billed" : "charged", value: usd(s.value) },
            ...(s.last ? [] : [{ label: "of the bill", value: pct(s.value, total) }]),
          ],
        }))}
        <Bar dataKey="start" stackId="w" fill="transparent" isAnimationActive={false} />
        <Bar
          dataKey="value"
          stackId="w"
          radius={3}
          maxBarSize={46}
          minPointSize={2}
          isAnimationActive={false}
        >
          {steps.map((s) => (
            <Cell key={s.label} fill={s.last ? "var(--nd-ink)" : "var(--nd-mark)"} />
          ))}
          <LabelList
            dataKey="value"
            position="top"
            formatter={(v: unknown) => usd(Number(v))}
            style={{ fontSize: 11, fontWeight: 600, fill: "var(--nd-ink)" }}
          />
        </Bar>
      </BarChart>
    </Frame>
  );
}
