import { CheckCircle2, CircleAlert, TriangleAlert } from "lucide-react";
import { StatusBadge } from "@/components/common/StatusBadge";
import { LEVEL_LABEL, type AttentionItem, type Level } from "./thresholds";

const ICON = {
  act: [TriangleAlert, "text-nd-act"],
  watch: [CircleAlert, "text-nd-watch"],
  steady: [CheckCircle2, "text-nd-ink-2"],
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
            className="grid grid-cols-[18px_1fr_auto] gap-2.5 border-t border-nd-line py-1.5 first:border-0 first:pt-0"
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

const PILL = { act: "critical", watch: "warning" } as const;
export function LevelPill({ level }: { level: Level }) {
  return level === "steady" ? (
    <>{LEVEL_LABEL.steady}</>
  ) : (
    <StatusBadge status={PILL[level]} label={LEVEL_LABEL[level]} />
  );
}
