import { useEffect, useState } from "react";

const MINUTE = 60_000;
/** A tab nobody looks at, a tab nobody touches, and the full-screen wall display. */
export const PAUSE_AFTER = { hidden: 10 * MINUTE, unused: 20 * MINUTE, wall: 240 * MINUTE };

const INPUT = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
const DRAFT = "textarea, [role=dialog] input, form input, [contenteditable=true]";

/**
 * True while nobody is using this tab. An open SPEHR page keeps downloading, around the clock if it is forgotten, and
 * that alone can use up the Supabase transfer allowance. Text someone typed and has not saved keeps the tab awake.
 */
export function useIdlePause(): boolean {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    let last = Date.now();
    const typed = new WeakSet<Element>();

    const wake = () => {
      last = Date.now();
      setPaused(false);
    };
    // Browsers report a "move" when the page changes under a resting pointer: that is not a person.
    const onMove = (e: PointerEvent) => {
      if (e.movementX || e.movementY) wake();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") wake();
    };
    const onTyped = (e: Event) => {
      if (e.target instanceof Element) typed.add(e.target);
    };
    const hasDraft = () =>
      [...document.querySelectorAll(DRAFT)].some(
        (el) => typed.has(el) && !!((el as HTMLInputElement).value ?? el.textContent)?.trim(),
      );

    const timer = setInterval(() => {
      const limit =
        document.visibilityState !== "visible"
          ? PAUSE_AFTER.hidden
          : document.fullscreenElement
            ? PAUSE_AFTER.wall
            : PAUSE_AFTER.unused;
      if (Date.now() - last >= limit && !hasDraft()) setPaused(true);
    }, MINUTE / 2);

    const opts = { capture: true, passive: true };
    for (const name of INPUT) window.addEventListener(name, wake, opts);
    window.addEventListener("pointermove", onMove, opts);
    window.addEventListener("input", onTyped, opts);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      for (const name of INPUT) window.removeEventListener(name, wake, opts);
      window.removeEventListener("pointermove", onMove, opts);
      window.removeEventListener("input", onTyped, opts);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return paused;
}
