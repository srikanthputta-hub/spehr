import type { Bar } from "../selectors";
import { NOT_RECORDED, OTHER } from "../tokens";
import { EmptyChart } from "../ChartCard";
import { int } from "../format";

/**
 * Ranked horizontal bars. With `onSelect` each row is a button, so filtering works from the keyboard; without it the
 * bars only inform. `format` prints the value, `color` paints a bar (facilities keep their colour).
 */
export function RankedBars({
  items,
  selected,
  onSelect,
  unit,
  labelWidth = 136,
  columns = 1,
  format = int,
  label = (key) => key,
  color,
  title,
  valueWidth = 40,
  action = "Filter the page",
  roomy = false,
  empty,
}: {
  items: Bar[];
  selected?: string | null;
  onSelect?: (key: string) => void;
  unit: string;
  labelWidth?: number;
  columns?: 1 | 2;
  format?: (n: number) => string;
  label?: (key: string) => string;
  color?: (key: string) => string | undefined;
  /** hover text of a row; the label itself by default */
  title?: (key: string) => string;
  /** pixels kept free for the number beside the longest bar */
  valueWidth?: number;
  /** what selecting a row does, for screen readers */
  action?: string;
  /** wider rows for a short list in a tall card */
  roomy?: boolean;
  empty?: string;
}) {
  if (!items.length) return <EmptyChart>{empty}</EmptyChart>;
  const max = Math.max(...items.map((i) => i.value)) || 1;
  const row = `grid w-full items-center gap-2 rounded text-left text-xs ${roomy ? "py-1.5" : "py-[2.5px]"}`;
  const grid = { gridTemplateColumns: `minmax(0, min(${labelWidth}px, 52%)) minmax(0, 1fr)` };
  const cells = (i: Bar) => (
    <>
      <span className="truncate" title={title?.(i.key) ?? label(i.key)}>
        {label(i.key)}
      </span>{" "}
      <span className="flex items-center gap-1.5">
        <span
          className="h-3 flex-none rounded-r"
          style={{
            width: `max(2px, calc((100% - ${valueWidth}px) * ${i.value / max}))`,
            background:
              color?.(i.key) ??
              (i.key === NOT_RECORDED || i.key === OTHER ? "var(--nd-line-2)" : "var(--nd-mark)"),
          }}
        />
        <b className="font-semibold tabular-nums">{format(i.value)}</b>
      </span>
    </>
  );
  return (
    <ul
      className={columns === 2 ? "grid grid-flow-row gap-x-9 sm:grid-flow-col sm:grid-cols-2" : ""}
      style={
        columns === 2
          ? { gridTemplateRows: `repeat(${Math.ceil(items.length / 2)}, auto)` }
          : undefined
      }
    >
      {items.map((i) => (
        <li key={i.key} className={selected && selected !== i.key ? "opacity-30" : ""}>
          {onSelect ? (
            <button
              type="button"
              aria-pressed={selected === i.key}
              aria-label={`${label(i.key)} ${format(i.value)} ${unit}. ${action}`}
              onClick={() => onSelect(i.key)}
              className={`${row} hover:bg-nd-hover`}
              style={grid}
            >
              {cells(i)}
            </button>
          ) : (
            <div className={row} style={grid}>
              {cells(i)}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
