import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatDateTime, formatTime } from "@/lib/format";
import { axisTicks } from "@/components/chart/logic/trend";
import type { Range } from "@/components/chart/logic/results";

export interface TrendPoint {
  t: number;
  value: number;
  second?: number;
  /** H, L or CRITICAL as shown beside the value; "" when normal. */
  flag: string;
  /** With two lines: the mark on each, when the flag belongs to only one of them. */
  marks?: { value: string; second: string };
}

const tick = { fontSize: 11, fill: "var(--muted-foreground)" } as const;
const clock = (t: number) => formatTime(t).replace(" UTC", "");
const day = (t: number) => new Date(t).getUTCDate();

/** Mark for a reading: small when normal, larger and in the critical colour when flagged, with the flag written above. */
function mark(color: string, key: "value" | "second", labels: boolean) {
  // recharts passes untyped dot properties
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return function Mark({ cx, cy, payload, index }: any) {
    if (cx == null || cy == null) return <g key={index} />;
    const flag: string = payload.marks ? payload.marks[key] : payload.flag;
    const flagged = !!flag;
    return (
      <g key={index}>
        <circle
          cx={cx}
          cy={cy}
          r={flagged ? 4.5 : 3}
          fill={flagged ? "var(--critical)" : color}
          stroke="var(--card)"
          strokeWidth={1.5}
        />
        {flagged && labels && (
          <text
            x={cx}
            y={cy - 9}
            textAnchor="middle"
            fontSize={11}
            fontWeight={700}
            fill="var(--foreground)"
          >
            {flag}
          </text>
        )}
      </g>
    );
  };
}

/** One measurement over time against its reference range (shaded). Two lines only for blood pressure. */
export function TrendChart({
  points,
  ranges,
  unit,
  names,
  height = 190,
}: {
  points: TrendPoint[];
  ranges: (Range | null)[];
  unit: string;
  names: [string] | [string, string];
  height?: number;
}) {
  const ticks = axisTicks(
    points.flatMap((p) => (p.second === undefined ? [p.value] : [p.value, p.second])),
    ranges,
  );
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const labels = points.length <= 16;
  const manyDays = points.length > 1 && day(points[0].t) !== day(points[points.length - 1].t);
  return (
    <div>
      {names.length === 2 && (
        <div className="flex gap-4 px-1 text-[12px] text-foreground">
          {names.map((n, i) => (
            <span key={n} className="inline-flex items-center gap-1.5">
              <i
                className="h-0.5 w-4 rounded"
                style={{ background: i ? "var(--chart-line-2)" : "var(--chart-line)" }}
              />
              {n}
            </span>
          ))}
        </div>
      )}
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={points}
            margin={{ top: 16, right: 38, bottom: 0, left: 0 }}
            accessibilityLayer
          >
            {ranges.map(
              (r, i) =>
                r && (
                  <ReferenceArea
                    key={i}
                    y1={r.lo ?? lo}
                    y2={r.hi ?? hi}
                    fill="var(--muted-foreground)"
                    fillOpacity={0.14}
                    strokeOpacity={0}
                    ifOverflow="hidden"
                  />
                ),
            )}
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="t"
              type="number"
              domain={["dataMin", "dataMax"]}
              tick={tick}
              tickLine={false}
              axisLine={false}
              minTickGap={manyDays ? 56 : 28}
              tickFormatter={(t: number) =>
                manyDays
                  ? formatDateTime(t)
                      .replace(/ \d{4}, | UTC/g, " ")
                      .trim()
                  : clock(t)
              }
            />
            <YAxis
              domain={[lo, hi]}
              width={44}
              tick={tick}
              tickLine={false}
              axisLine={false}
              ticks={ticks}
            />
            <Tooltip
              isAnimationActive={false}
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const p = payload?.[0]?.payload as TrendPoint | undefined;
                if (!active || !p) return null;
                return (
                  <div className="rounded-md border border-border bg-popover px-2.5 py-1.5 text-[12px] text-popover-foreground shadow-md">
                    <div className="text-muted-foreground">{formatDateTime(p.t)}</div>
                    <div className="font-semibold tabular-nums">
                      {p.second === undefined ? p.value : `${p.value}/${p.second}`} {unit}
                      {p.flag && ` ${p.flag}`}
                    </div>
                  </div>
                );
              }}
            />
            <Line
              dataKey="value"
              name={names[0]}
              type="linear"
              stroke="var(--chart-line)"
              strokeWidth={2}
              dot={mark("var(--chart-line)", "value", labels)}
              isAnimationActive={false}
            />
            {names.length === 2 && (
              <Line
                dataKey="second"
                name={names[1]}
                type="linear"
                stroke="var(--chart-line-2)"
                strokeWidth={2}
                dot={mark("var(--chart-line-2)", "second", labels)}
                isAnimationActive={false}
              />
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
