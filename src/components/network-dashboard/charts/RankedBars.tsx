import type { Bar } from "../selectors";
import { NOT_RECORDED } from "../tokens";
import { EmptyChart } from "../ChartCard";
import { int } from "../format";

/** Ranked horizontal bars. Each row is a button, so filtering works from the keyboard. */
export function RankedBars({
  items,
  selected,
  onSelect,
  unit,
  labelWidth = 136,
  columns = 1,
}: {
  items: Bar[];
  selected: string | null;
  onSelect: (key: string) => void;
  unit: string;
  labelWidth?: number;
  columns?: 1 | 2;
}) {
  if (!items.length) return <EmptyChart />;
  const max = Math.max(...items.map((i) => i.value));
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
          <button
            type="button"
            aria-pressed={selected === i.key}
            aria-label={`${i.key}, ${int(i.value)} ${unit}. Filter the page`}
            onClick={() => onSelect(i.key)}
            className="grid w-full items-center gap-2 rounded py-[2.5px] text-left text-xs hover:bg-nd-hover"
            style={{ gridTemplateColumns: `minmax(0, ${labelWidth}px) minmax(0, 1fr)` }}
          >
            <span className="truncate" title={i.key}>
              {i.key}
            </span>
            <span className="flex items-center gap-1.5">
              {/* 40px stay free for the number beside the longest bar */}
              <span
                className="h-3 flex-none rounded-r"
                style={{
                  width: `max(2px, calc((100% - 40px) * ${i.value / max}))`,
                  background: i.key === NOT_RECORDED ? "var(--nd-line-2)" : "var(--nd-mark)",
                }}
              />
              <b className="font-semibold tabular-nums">{int(i.value)}</b>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
