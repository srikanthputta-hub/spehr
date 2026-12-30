import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface QueueTab {
  id: string;
  label: string;
  /** How many there are; null while it is not known, which is not the same as none. */
  count?: number | null;
}

/** `scrollClassName` of a DataTable that is the page's one list: down to the bottom of the window, in its own box. */
export const PAGE_LIST = "max-h-[max(24rem,calc(100dvh-17rem))]";

/**
 * The frame of every department queue: views with their counts on one line, the list under it, and the selected item
 * beside the list, so the list keeps its place while an item is worked on. Below `lg` the item comes after the list and
 * is scrolled into view when it opens.
 */
export function WorkQueue({
  label,
  tabs,
  tab,
  onTab,
  note,
  children,
  detail,
  detailLabel,
  onCloseDetail,
  wideDetail = false,
}: {
  /** Names the group of views, e.g. "Medication orders". */
  label: string;
  tabs: QueueTab[];
  tab: string;
  onTab: (id: string) => void;
  /** Right end of the view line, e.g. the longest wait. */
  note?: ReactNode;
  /** The list, normally a DataTable. */
  children: ReactNode;
  detail?: ReactNode;
  detailLabel: string;
  /** Gives the item a close button. For a queue that opens with nothing selected. */
  onCloseDetail?: () => void;
  /** More room beside the list for a pane that is read and written in, such as a report. */
  wideDetail?: boolean;
}) {
  return (
    <div>
      <div className="flex min-h-8 flex-wrap items-center gap-x-1 border-b border-line bg-surface px-2">
        <div role="group" aria-label={label} className="flex flex-wrap">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={t.id === tab}
              onClick={() => onTab(t.id)}
              className={cn(
                "h-8 cursor-pointer whitespace-nowrap border-b-2 px-2.5 text-sm",
                t.id === tab
                  ? "border-teal font-semibold text-ink"
                  : "border-transparent text-ink-2 hover:bg-surface-3 hover:text-ink",
              )}
            >
              {t.label}{" "}
              {t.count !== undefined && (
                <span className="ml-0.5 tabular-nums text-ink-3">
                  {t.count === null ? "…" : t.count}
                </span>
              )}
            </button>
          ))}
        </div>
        {note && <div className="ml-auto px-1 text-xs text-ink-3">{note}</div>}
      </div>
      <ListWithDetail
        detail={detail}
        detailLabel={detailLabel}
        onCloseDetail={onCloseDetail}
        size={wideDetail ? "report" : "read"}
      >
        {children}
      </ListWithDetail>
    </div>
  );
}

/** The width of the pane beside a list, from 1024 px and from 1280 px. */
const PANE = {
  read: "lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px]",
  work: "lg:grid-cols-[minmax(0,1fr)_400px] xl:grid-cols-[minmax(0,1fr)_460px]",
  report: "lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_540px]",
};

/** A list and, while something is selected, the pane beside it. For a list that has no views to choose from. */
export function ListWithDetail({
  children,
  detail,
  detailLabel,
  onCloseDetail,
  size = "read",
}: {
  children: ReactNode;
  detail?: ReactNode;
  detailLabel: string;
  onCloseDetail?: () => void;
  /**
   * "work" is for a pane that is worked in, not only read: it is always chosen by a person, so it comes into view when
   * it opens. "report" has room for writing a report.
   */
  size?: keyof typeof PANE;
}) {
  return (
    <div className={cn(detail && ["lg:grid", PANE[size]])}>
      <div className="min-w-0">{children}</div>
      {detail && (
        <DetailPane label={detailLabel} onClose={onCloseDetail} reveal={size === "work"}>
          {detail}
        </DetailPane>
      )}
    </div>
  );
}

function DetailPane({
  label,
  onClose,
  reveal,
  children,
}: {
  label: string;
  onClose?: () => void;
  /** Scroll a phone to the first item too: a person chose it. */
  reveal: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const first = useRef(!reveal && !onClose);
  useEffect(() => {
    // The item a page opens with must not pull a phone past the list; one that is chosen must be seen. An item that can
    // be closed was chosen.
    if (first.current) {
      first.current = false;
      return;
    }
    if (window.matchMedia("(max-width: 1023px)").matches)
      ref.current?.scrollIntoView({ block: "start" });
  }, [label]);
  return (
    <section
      ref={ref}
      aria-label={label}
      className="border-line bg-surface max-lg:border-t-2 lg:sticky lg:top-[calc(var(--sim-strip-h))] lg:max-h-[calc(100vh-var(--sim-strip-h))] lg:self-start lg:overflow-y-auto lg:border-l"
    >
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close details"
          className="float-right m-1.5 grid h-7 w-7 cursor-pointer place-items-center rounded-md text-ink-2 hover:bg-surface-4"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      )}
      {children}
    </section>
  );
}

/** A titled block of a detail pane. */
export function DetailSection({
  title,
  children,
  className,
  ...rest
}: {
  title: string;
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <section className={cn("border-b border-line px-3 py-2 text-sm", className)} {...rest}>
      <h3 className="text-xs font-semibold text-ink-2">{title}</h3>
      <div className="mt-0.5 text-ink">{children}</div>
    </section>
  );
}
