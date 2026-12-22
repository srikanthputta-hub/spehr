import { CheckCircle2, CircleAlert, TriangleAlert } from "lucide-react";
import { LEVEL_LABEL, type AttentionItem, type Level } from "./thresholds";

const ICON = {
  act: [TriangleAlert, "text-nd-act"],
  watch: [CircleAlert, "text-nd-watch"],
  steady: [CheckCircle2, "text-nd-good"],
} as const;

export function AttentionList({
  items,
  onGo,
}: {
  items: AttentionItem[];
  onGo: (go: NonNullable<AttentionItem["go"]>) => void;
}) {
  return (
    <ul>
      {items.map((i) => {
        const [Icon, tone] = ICON[i.level];
        return (
          <li
            key={i.id}
            className="grid grid-cols-[18px_1fr_auto] gap-2.5 border-t border-nd-line py-2.5 first:border-0 first:pt-0.5"
          >
            <Icon className={`mt-0.5 h-[17px] w-[17px] ${tone}`} aria-hidden />
            <div>
              <span className="sr-only">{LEVEL_LABEL[i.level]}: </span>
              <b className="font-semibold">{i.title}</b>
              <p className="text-xs text-nd-ink-2">{i.detail}</p>
            </div>
            {i.go && (
              <button
                type="button"
                aria-label={`View: ${i.title}`}
                onClick={() => onGo(i.go!)}
                className="nd-tools self-start rounded p-1 text-xs font-semibold text-nd-accent hover:underline"
              >
                View
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const PILL: Record<Level, [string, string]> = {
  act: ["bg-critical-soft text-nd-act", "▲"],
  watch: ["bg-warning-soft text-nd-watch", "◆"],
  steady: ["bg-success-soft text-nd-good", "●"],
};
export function LevelPill({ level }: { level: Level }) {
  const [cls, mark] = PILL[level];
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-px text-[11.5px] font-semibold ${cls}`}
    >
      <span aria-hidden>{mark}</span>
      {LEVEL_LABEL[level]}
    </span>
  );
}
