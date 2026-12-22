import { Area, Bar, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import type { Series, TrendPoint } from "../history";
import { niceTicks } from "./finance-charts";
import { axis, Frame, grid, TILE, tooltip } from "./time-charts";

/**
 * One chart for every trend of the 7 and 30-day pages. `stack` and `area` add the series up, `group` puts columns side
 * by side, `line` overlays them. A bucket without a snapshot stays empty.
 */
export function TrendChart({
  points,
  series,
  kind = "stack",
  format,
  tick = format,
  unit,
  limit,
  max,
  height = TILE,
}: {
  points: TrendPoint[];
  series: Series[];
  kind?: "stack" | "area" | "group" | "line";
  format: (n: number) => string;
  /** shorter form for the axis */
  tick?: (n: number) => string;
  /** names the total in the tooltip; without it no total is shown */
  unit?: string;
  limit?: { at: number; label: string };
  /** fixed top of the axis */
  max?: number;
  height?: number;
}) {
  const stackId = kind === "stack" || kind === "area" ? "s" : undefined;
  const axisText = new Map(points.map((p) => [p.t, p.axis]));
  const tops = points.flatMap((p) =>
    stackId ? [p.total ?? 0] : series.map((s) => p.values[s.key] ?? 0),
  );
  const ticks = niceTicks(max ?? Math.max(limit?.at ?? 0, ...tops));
  return (
    <Frame height={height} grow>
      <ComposedChart
        data={points}
        margin={{ top: 20, right: 10, bottom: 0, left: 0 }}
        barCategoryGap="22%"
        accessibilityLayer
      >
        {grid}
        <XAxis
          dataKey="t"
          {...axis}
          ticks={points.filter((p) => p.axis).map((p) => p.t)}
          // drops labels evenly when a phone has no room for all of them
          interval="equidistantPreserveStart"
          tickFormatter={(t: string) => axisText.get(t) ?? ""}
        />
        <YAxis
          {...axis}
          width={44}
          tickFormatter={tick}
          ticks={ticks}
          domain={[0, ticks[ticks.length - 1]]}
        />
        {tooltip((p: TrendPoint) => ({
          head: p.label,
          rows: [
            ...(unit && p.total !== null ? [{ label: unit, value: format(p.total) }] : []),
            ...[...series].reverse().flatMap((s) => {
              const v = p.values[s.key];
              return v === null || v === undefined
                ? []
                : [{ label: s.label, value: format(v), color: s.color }];
            }),
          ],
        }))}
        {series.map((s) => {
          const data = {
            dataKey: (p: TrendPoint) => p.values[s.key],
            name: s.label,
            isAnimationActive: false,
          };
          if (kind === "area")
            return (
              <Area
                key={s.key}
                {...data}
                stackId={stackId}
                type="linear"
                fill={s.color}
                fillOpacity={0.78}
                stroke="var(--nd-card)"
                strokeWidth={1.5}
                activeDot={false}
              />
            );
          if (kind === "line")
            return (
              <Line
                key={s.key}
                {...data}
                type="linear"
                stroke={s.color}
                strokeWidth={2}
                // a value between two gaps has no line to sit on
                dot={points.length < 3 ? { r: 3, fill: s.color } : false}
              />
            );
          return (
            <Bar
              key={s.key}
              {...data}
              stackId={stackId}
              fill={s.color}
              stroke="var(--nd-card)"
              strokeWidth={stackId ? 1 : 0}
              maxBarSize={28}
            />
          );
        })}
        {limit && limit.at > 0 && (
          <ReferenceLine
            y={limit.at}
            stroke="var(--nd-ink-2)"
            strokeWidth={1.5}
            strokeDasharray="6 4"
            label={{
              value: limit.label,
              position: "insideBottomLeft",
              fontSize: 11,
              fontWeight: 600,
              fill: "var(--nd-ink)",
            }}
          />
        )}
      </ComposedChart>
    </Frame>
  );
}
