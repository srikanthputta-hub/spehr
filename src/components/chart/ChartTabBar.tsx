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
    <nav aria-label="Chart tabs" className="border-b border-border bg-card print:hidden">
      <div ref={row} className="relative flex overflow-x-auto px-1 md:px-3 [scrollbar-width:none]">
        {CHART_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            title={`${t.label} (g then ${t.shortcut})`}
            aria-current={active === t.key ? "page" : undefined}
            onClick={() => onOpen(t.key)}
            className={cn(
              "h-10 shrink-0 border-b-2 px-3 text-[13px] font-semibold outline-offset-[-2px]",
              active === t.key
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
    </nav>
  );
}

/** Links to the sections of the open tab. */
export function SectionLinks({ tab, onOpen }: { tab: ChartTab; onOpen: (anchor: string) => void }) {
  const sections = CHART_TABS.find((t) => t.key === tab)?.sections ?? [];
  if (sections.length < 2) return null;
  return (
    <nav
      aria-label="Sections on this tab"
      className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] print:hidden"
    >
      {sections.map((s) => (
        <a
          key={s.id}
          href={`#${s.id}`}
          onClick={(e) => {
            e.preventDefault();
            onOpen(s.id);
          }}
          className="font-semibold text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
        >
          {s.label}
        </a>
      ))}
    </nav>
  );
}
