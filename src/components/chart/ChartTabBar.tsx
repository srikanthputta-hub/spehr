import { useEffect, useRef } from "react";
import { CHART_TABS, type ChartTab } from "@/components/chart/tabs";
import { cn } from "@/lib/utils";

/** The one row of chart tabs, pinned under the patient banner. Scrolls sideways on a narrow screen. */
export function ChartTabBar({
  active,
  onOpen,
}: {
  active: ChartTab;
  onOpen: (tab: ChartTab) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = row.current;
    const tab = box?.querySelector<HTMLElement>("[aria-current]");
    if (box && tab) box.scrollLeft = tab.offsetLeft - (box.clientWidth - tab.offsetWidth) / 2;
  }, [active]);
  return (
    <nav aria-label="Chart tabs" className="min-w-0 flex-1 print:hidden">
      <div
        ref={row}
        className="relative flex h-9 overflow-x-auto px-1 max-md:h-11 [scrollbar-width:none]"
      >
        {CHART_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            title={`${t.label} (g then ${t.shortcut})`}
            aria-current={active === t.key ? "page" : undefined}
            onClick={() => onOpen(t.key)}
            className={cn(
              "h-full shrink-0 border-b-2 px-2.5 text-sm outline-offset-[-2px]",
              active === t.key
                ? "border-teal font-semibold text-foreground"
                : "border-transparent text-ink-2 hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
    </nav>
  );
}

/** Links to the sections of the open tab. Results has its own list of groups instead. */
export function SectionLinks({ tab, onOpen }: { tab: ChartTab; onOpen: (anchor: string) => void }) {
  const sections = CHART_TABS.find((t) => t.key === tab)?.sections ?? [];
  if (tab === "results" || sections.length < 2) return null;
  return (
    <nav
      aria-label="Sections on this tab"
      className="flex flex-wrap gap-x-4 gap-y-1 text-xs print:hidden"
    >
      {sections.map((s) => (
        <a
          key={s.id}
          href={`#${s.id}`}
          onClick={(e) => {
            e.preventDefault();
            onOpen(s.id);
          }}
          className="text-teal hover:underline"
        >
          {s.label}
        </a>
      ))}
    </nav>
  );
}
