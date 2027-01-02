import { useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { AllergyItem } from "@/lib/allergies";
import { cn } from "@/lib/utils";

const label = (a: AllergyItem) => (a.reaction ? `${a.name} (${a.reaction})` : a.name);
/** Between the last allergy shown and the button, in pixels. */
const GAP = 6;

/**
 * Recorded allergies on one line. When they do not all fit, the line ends in "+3 more", which opens the full list by
 * tap or keyboard, so a cut list always says that it is one. On paper every allergy is written out.
 */
export function AllergyLine({
  items,
  charted,
  className,
  iconClassName,
}: {
  items: AllergyItem[];
  /** Whether the charted rows were read too. Until then the patient record alone may not be the whole list. */
  charted: "read" | "loading" | "failed";
  className?: string;
  iconClassName: string;
}) {
  const line = useRef<HTMLSpanElement>(null);
  const full = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLSpanElement>(null);
  /** How many are shown; null when everything fits. */
  const [shown, setShown] = useState<number | null>(null);

  const text = items.map(label).join(", ");
  const note = { read: "", loading: ", …", failed: " (the list may be incomplete)" }[charted];
  const more = (hidden: number) =>
    [hidden > 0 ? `+${hidden} more` : "Show all", charted === "failed" && "may be incomplete"]
      .filter(Boolean)
      .join(", ");
  const widest = more(items.length - 1);

  useLayoutEffect(() => {
    const measure = () => {
      const room = line.current!.getBoundingClientRect().width;
      // Not on screen at this window width.
      if (room === 0) return;
      const { left, width } = full.current!.getBoundingClientRect();
      if (width <= room + 0.5) return setShown(null);
      const free = room - GAP - button.current!.getBoundingClientRect().width;
      const fit = [...full.current!.querySelectorAll("[data-item]")].filter(
        (el) => el.getBoundingClientRect().right - left <= free,
      ).length;
      setShown(Math.max(1, fit));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(line.current!);
    // The text grows or shrinks when the web font arrives.
    watch.observe(full.current!);
    return () => watch.disconnect();
  }, [text, note, widest]);

  const cut = shown !== null;
  const icon = (
    <AlertTriangle className={cn("mr-1 inline align-[-2px]", iconClassName)} aria-hidden />
  );
  return (
    <span className={cn("block min-w-0", className)}>
      <span className="hidden print:inline">
        {icon}
        {text}
        {note}
      </span>
      <span ref={line} className="relative block print:hidden" title={text + note}>
        {/* Never seen: gives the line its full width where there is room, and is what is measured. */}
        <span aria-hidden className="invisible relative block h-0 overflow-hidden whitespace-pre">
          <span ref={full} className="inline-block">
            {icon}
            {items.map((a, i) => (
              <span key={a.name} data-item="">
                {label(a)}
                {i < items.length - 1 && ", "}
              </span>
            ))}
            {note}
          </span>
          <span ref={button} className="absolute">
            {widest}
          </span>
        </span>
        <span className="flex items-baseline" style={{ gap: GAP }}>
          <span className="min-w-0 truncate">
            {icon}
            {cut ? items.slice(0, shown).map(label).join(", ") : text}
            {cut ? shown < items.length && "," : note}
          </span>
          {cut && (
            <Popover>
              <PopoverTrigger
                type="button"
                aria-label={`${more(items.length - shown)}: show the full list of allergies`}
                // The line stays as low as it is; the touch area around the words is at least 40 px high.
                className="relative min-h-0 min-w-0 shrink-0 cursor-pointer whitespace-nowrap rounded-sm underline underline-offset-2 after:absolute after:-inset-x-1.5 after:-inset-y-3 after:content-['']"
              >
                {more(items.length - shown)}
              </PopoverTrigger>
              <PopoverContent
                align="start"
                collisionPadding={12}
                aria-label="All allergies"
                className="max-h-[min(24rem,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-1.5rem)] overflow-y-auto p-0 text-[max(0.8125rem,11px)] print:hidden"
              >
                <h2 className="border-b border-border px-3 py-2 font-semibold">
                  Allergies ({items.length})
                </h2>
                <ul className="divide-y divide-border" data-testid="all-allergies">
                  {items.map((a) => (
                    <li key={a.name} className="px-3 py-1.5">
                      <span className={className}>{a.name}</span>
                      <span className="block text-[max(0.75rem,11px)] text-muted-foreground">
                        {a.reaction ?? "Reaction not recorded"}
                      </span>
                    </li>
                  ))}
                </ul>
                {charted !== "read" && (
                  <p className="border-t border-border px-3 py-2 text-[max(0.75rem,11px)]">
                    {charted === "loading"
                      ? "Still reading the rest of the list…"
                      : "This list may be incomplete: the charted allergies could not be read."}
                  </p>
                )}
              </PopoverContent>
            </Popover>
          )}
        </span>
      </span>
    </span>
  );
}
