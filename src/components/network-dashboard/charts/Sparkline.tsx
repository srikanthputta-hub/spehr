/** Decorative trend line, oldest value first. The card beside it carries the numbers. */
export function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return <div className="h-7" />;
  const W = 160;
  const H = 28;
  const max = Math.max(...values, 1);
  const x = (i: number) => 2 + (i * (W - 4)) / (values.length - 1);
  const y = (n: number) => H - 3 - (n / max) * (H - 7);
  const d = values.map((n, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(n).toFixed(1)}`).join("");
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="block h-7 w-full"
      aria-hidden
    >
      <path d={`${d}L${x(values.length - 1)} ${H}L2 ${H}Z`} fill="var(--nd-mark)" opacity={0.1} />
      <path
        d={d}
        fill="none"
        stroke="var(--nd-mark)"
        strokeWidth={1.6}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
