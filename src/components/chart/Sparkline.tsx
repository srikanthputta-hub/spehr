import { sparkShape } from "@/components/chart/logic/trend";
import type { Range } from "@/components/chart/logic/results";

const W = 96;
const H = 28;

/** A small trend with its reference range shaded. `label` says in words what the line shows. */
export function Sparkline({
  data,
  range,
  label,
}: {
  data: { t: number; value: number }[];
  range: Range | null;
  label: string;
}) {
  if (data.length < 2) return null;
  const { points, band } = sparkShape(data, range, W, H);
  const last = points[points.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={label}>
      {band && (
        <rect
          x={0}
          width={W}
          y={band.top}
          height={Math.max(1, band.bottom - band.top)}
          fill="var(--muted-foreground)"
          opacity={0.16}
        />
      )}
      <polyline
        points={points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
        fill="none"
        stroke="var(--chart-line)"
        strokeWidth={1.75}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={last.x} cy={last.y} r={2.75} fill="var(--chart-line)" />
    </svg>
  );
}
