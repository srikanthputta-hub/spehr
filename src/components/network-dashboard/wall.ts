/** Pure parts of the wall display. */
export const INTERVALS = [10, 15, 30, 60, 120] as const;
export const DEFAULT_INTERVAL = 15;
export const INTERVAL_KEY = "nd-wall-seconds";

export const parseInterval = (raw: string | null): number =>
  INTERVALS.find((s) => s === Number(raw)) ?? DEFAULT_INTERVAL;

/** The layout is drawn for a 1280 px screen and enlarged to fill a bigger one, so type grows with the wall. */
export const wallZoom = (width: number) => Math.min(3, Math.max(1, width / 1280));

/**
 * Where to scroll next on a page taller than the screen: the first card that is cut off moves to the top. null when
 * the end is already in view, which means it is time for the next page. All values in pixels from the top.
 */
export function nextStop(
  cards: { top: number; bottom: number }[],
  scroll: { at: number; view: number; max: number },
): number | null {
  const { at, view, max } = scroll;
  if (at >= max - 2) return null;
  const cut = cards.filter((c) => c.bottom > at + view + 2 && c.top > at + 2);
  // A card taller than the screen has no better place to stop than one screen further down.
  const to = cut.length ? Math.min(...cut.map((c) => c.top)) : at + view * 0.9;
  return Math.min(max, Math.max(at + 1, to));
}
