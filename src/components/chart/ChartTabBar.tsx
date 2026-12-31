import {
  CHART_TABS,
  TABS_ROW1,
  TABS_ROW2,
  TABS_ROW3,
  type ChartTab,
  type TabDef,
} from "@/components/chart/tabs";
import { useChart } from "@/components/chart/chart-context";
import { ChevronDown } from "lucide-react";
import { cdsButtonLabel } from "@/lib/care-gaps";
import { cn } from "@/lib/utils";

function TabRow({
  tabs,
  active,
  onOpen,
  cream = false,
}: {
  tabs: TabDef[];
  active: ChartTab;
  onOpen: (tab: ChartTab) => void;
  cream?: boolean;
}) {
  return (
    <div className="flex items-center gap-1">
      {tabs.map((t) => {
        const isActive = active === t.key;
        return (
          <button
            key={t.key}
            type="button"
            onClick={() => onOpen(t.key)}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "flex-1 rounded-b-sm rounded-t-[14px] border border-b-0 px-3 py-1.5 text-[13px] font-medium text-slate-900 transition",
              isActive && "font-semibold shadow-inner",
              cream
                ? isActive
                  ? "border-amber-400 bg-[#fdfbe8]"
                  : "border-amber-300/60 bg-[#f0ecdc] hover:bg-[#fdfbe8]"
                : isActive
                  ? "border-[#5b8bc7] bg-[#7fa9d8]"
                  : "border-[#7fa9d8] bg-[#a8c5e3] hover:bg-[#7fa9d8]",
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

/** The three rows of chart tabs, or one list on a phone, with the suggested order set beside them. */
export function ChartTabBar({
  active,
  onOpen,
}: {
  active: ChartTab;
  onOpen: (tab: ChartTab) => void;
}) {
  const { cds, openProtocol } = useChart();
  const suggestion = cds.rows?.[0];
  return (
    <nav className="space-y-1.5 print:hidden" aria-label="Chart sections">
      <label className="relative block md:hidden">
        <span className="sr-only">Chart section</span>
        <select
          value={active}
          onChange={(e) => onOpen(e.target.value as ChartTab)}
          className="h-10 w-full appearance-none rounded-md border border-slate-400 bg-white pl-3 pr-9 text-sm font-semibold text-slate-900"
        >
          {CHART_TABS.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label}
            </option>
          ))}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-slate-600"
          aria-hidden
        />
      </label>
      <div className={cn("items-stretch gap-1", suggestion ? "flex" : "hidden md:flex")}>
        <div className="hidden min-w-0 flex-1 md:block">
          <TabRow tabs={TABS_ROW1} active={active} onOpen={onOpen} />
        </div>
        {suggestion && (
          <button
            type="button"
            onClick={openProtocol}
            className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-critical bg-critical-soft px-3 py-2 font-semibold leading-4 text-critical transition hover:brightness-95 md:w-auto md:whitespace-nowrap md:py-0"
          >
            <span className="relative flex h-2 w-2" aria-hidden>
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-red-600" />
            </span>
            <span>{cdsButtonLabel(suggestion.label)}</span>
          </button>
        )}
      </div>
      <div className="hidden space-y-1.5 md:block">
        <TabRow tabs={TABS_ROW2} active={active} onOpen={onOpen} />
        <TabRow tabs={TABS_ROW3} active={active} onOpen={onOpen} cream />
      </div>
    </nav>
  );
}
