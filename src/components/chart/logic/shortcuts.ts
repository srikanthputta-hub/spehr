/** Keyboard shortcuts of the chart: "g" then a letter opens a tab, "?" opens the list. Pure. */
import { CHART_TABS, type ChartTab } from "../tabs";

/** The second key must follow within this time. */
export const SEQUENCE_MS = 1_500;

export interface KeyState {
  /** When "g" was pressed; null when no sequence is open. */
  goAt: number | null;
}
export type ShortcutAction = { type: "tab"; tab: ChartTab } | { type: "help" } | null;

export function pressKey(
  state: KeyState,
  key: string,
  now: number,
): { state: KeyState; action: ShortcutAction } {
  if (key === "?") return { state: { goAt: null }, action: { type: "help" } };
  if (state.goAt !== null && now - state.goAt <= SEQUENCE_MS) {
    const tab = CHART_TABS.find((t) => t.shortcut === key.toLowerCase());
    if (tab) return { state: { goAt: null }, action: { type: "tab", tab: tab.key } };
  }
  return { state: { goAt: key === "g" ? now : null }, action: null };
}
