import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Minimize2, Pause, Play } from "lucide-react";
import { toolbarButton } from "./tokens";
import { utcTime } from "./format";
import { readStored, writeStored } from "./views";
import { INTERVAL_KEY, INTERVALS, nextStop, parseInterval } from "./wall";

const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * Bar and engine of the wall display. Shows one screenful after another, then the next page, and starts over after the
 * last. Rotation is what the reader asked for by opening it, so reduced motion only takes the movement out: screens
 * change at once and the progress line is gone. Pause, the arrow keys and Escape always work.
 */
export function WallBar({
  root,
  title,
  index,
  count,
  scope,
  status,
  onPage,
  onExit,
}: {
  /** the element that fills the screen and scrolls */
  root: HTMLElement | null;
  title: string;
  index: number;
  count: number;
  /** window and filters in words */
  scope: string;
  status: string;
  onPage: (index: number) => void;
  onExit: () => void;
}) {
  const [seconds, setSeconds] = useState(() => parseInterval(readStored(INTERVAL_KEY)));
  const [paused, setPaused] = useState(false);
  /** counts screens, so the timer and the progress line restart with each */
  const [tick, setTick] = useState(0);
  const [clock, setClock] = useState(() => utcTime(Date.now()));
  const bar = useRef<HTMLDivElement>(null);
  const exit = useRef<HTMLButtonElement>(null);

  const go = useCallback(
    (step: number) => {
      root?.scrollTo({ top: 0 });
      onPage((index + step + count) % count);
      setTick((n) => n + 1);
    },
    [root, onPage, index, count],
  );
  const advance = useCallback(() => {
    if (!root) return;
    const covered = bar.current?.offsetHeight ? bar.current.getBoundingClientRect().height : 0;
    const at = root.scrollTop;
    const cards = [...root.querySelectorAll("#nd-panel section")].map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top + at - covered - 12, bottom: r.bottom + at - covered };
    });
    const to = nextStop(cards, {
      at,
      view: root.clientHeight - covered,
      max: root.scrollHeight - root.clientHeight,
    });
    if (to === null) return go(1);
    root.scrollTo({ top: to, behavior: reduced() ? "auto" : "smooth" });
    setTick((n) => n + 1);
  }, [root, go]);

  // The dashboard renders again on every refresh; only a new screen may restart the timer.
  const latest = useRef(advance);
  useEffect(() => {
    latest.current = advance;
  });
  useEffect(() => {
    if (paused) return;
    const t = setTimeout(() => latest.current(), seconds * 1000);
    return () => clearTimeout(t);
  }, [paused, seconds, tick]);

  useEffect(() => {
    const t = setInterval(() => setClock(utcTime(Date.now())), 5000);
    return () => clearInterval(t);
  }, []);

  // One listener for as long as the display is open: replacing it on a render loses a key pressed in between. The
  // handlers are updated in the commit itself, so two quick arrow presses count from the page then shown.
  const handlers = useRef({ go, onExit });
  useLayoutEffect(() => {
    handlers.current = { go, onExit };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { go, onExit } = handlers.current;
      if (e.key === "Escape") onExit();
      const control = (e.target as HTMLElement).closest?.("button, select, input, a");
      if (e.key === "ArrowRight" && !control?.matches("select")) go(1);
      else if (e.key === "ArrowLeft" && !control?.matches("select")) go(-1);
      else if (e.key === " " && !control) {
        e.preventDefault();
        setPaused((p) => !p);
      }
    };
    // Escape in real full screen never reaches the page as a key; the browser leaves full screen instead.
    let was = !!document.fullscreenElement;
    const onFull = () => {
      if (was && !document.fullscreenElement) handlers.current.onExit();
      was = !!document.fullscreenElement;
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFull);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onFull);
    };
  }, []);

  // The rest of the app stays behind the display: out of reach of the keyboard, and not scrolling.
  useEffect(() => {
    if (!root) return;
    const hidden: HTMLElement[] = [];
    for (
      let el: HTMLElement = root;
      el.parentElement && el !== document.body;
      el = el.parentElement
    )
      for (const other of el.parentElement.children)
        if (other !== el && other instanceof HTMLElement && !other.inert) {
          other.inert = true;
          hidden.push(other);
        }
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    // The wall is read from across a room: full-size type, which wallZoom then enlarges.
    const { fontSize } = document.documentElement.style;
    document.documentElement.style.fontSize = "100%";
    exit.current?.focus({ preventScroll: true });
    return () => {
      for (const el of hidden) el.inert = false;
      document.documentElement.style.overflow = overflow;
      document.documentElement.style.fontSize = fontSize;
    };
  }, [root]);

  // Keep the screen on. Browsers drop the lock when the tab is hidden, so ask again when it is back.
  useEffect(() => {
    let lock: { release: () => Promise<void> } | undefined;
    let over = false;
    const ask = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const got = await navigator.wakeLock?.request("screen");
        if (over) void got?.release();
        else lock = got;
      } catch {
        /* not supported or refused: the screen follows its own settings */
      }
    };
    void ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      over = true;
      document.removeEventListener("visibilitychange", ask);
      void lock?.release().catch(() => undefined);
    };
  }, []);

  const square = `${toolbarButton} w-8 justify-center !px-0`;
  return (
    <div ref={bar} className="sticky top-0 z-30 -mx-4 mb-3 bg-nd-bg px-4 pt-3 sm:-mx-6 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-2.5">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <span className="text-xs text-nd-ink-2">{scope}</span>
        <span className="text-xs text-nd-ink-2" role="status">
          {status}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <span className="mr-2 text-xl font-semibold tabular-nums">
            {clock} <span className="text-xs font-medium text-nd-ink-2">UTC</span>
          </span>
          <button
            type="button"
            className={square}
            aria-label="Previous page"
            onClick={() => go(-1)}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </button>
          <span className="text-xs tabular-nums text-nd-ink-2">
            {index + 1} of {count}
          </span>
          <button type="button" className={square} aria-label="Next page" onClick={() => go(1)}>
            <ChevronRight className="h-4 w-4" aria-hidden />
          </button>
          <button type="button" className={toolbarButton} onClick={() => setPaused(!paused)}>
            {paused ? (
              <Play className="h-[15px] w-[15px]" aria-hidden />
            ) : (
              <Pause className="h-[15px] w-[15px]" aria-hidden />
            )}
            {paused ? "Resume" : "Pause"}
          </button>
          <select
            aria-label="Time per screen"
            value={seconds}
            onChange={(e) => {
              setSeconds(Number(e.target.value));
              writeStored(INTERVAL_KEY, e.target.value);
            }}
            className="h-8 rounded-md border border-nd-line bg-nd-card px-2 text-[max(0.78125rem,11px)] font-medium"
          >
            {INTERVALS.map((s) => (
              <option key={s} value={s}>
                {s < 60
                  ? `Every ${s} seconds`
                  : `Every ${s / 60 === 1 ? "minute" : `${s / 60} minutes`}`}
              </option>
            ))}
          </select>
          <button ref={exit} type="button" className={toolbarButton} onClick={onExit}>
            <Minimize2 className="h-[15px] w-[15px]" aria-hidden />
            Exit
          </button>
        </div>
      </div>
      <div className="h-0.5 bg-nd-line" aria-hidden>
        {!paused && (
          <i
            key={`${tick}-${seconds}`}
            className="nd-wall-progress block h-full bg-nd-accent motion-reduce:hidden"
            style={{ animationDuration: `${seconds}s` }}
          />
        )}
      </div>
    </div>
  );
}
