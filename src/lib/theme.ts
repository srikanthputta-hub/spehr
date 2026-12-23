import { useSyncExternalStore } from "react";

/** "system" follows the device's own light/dark setting. */
export type ThemeChoice = "system" | "light" | "dark";
export const THEME_KEY = "spehr.theme";
const CHOICES: ThemeChoice[] = ["system", "light", "dark"];
const DARK = "(prefers-color-scheme: dark)";

const listeners = new Set<() => void>();
// The choice made in this tab. Holds it when storage is blocked.
let chosen: ThemeChoice | null = null;

export function parseTheme(raw: string | null | undefined): ThemeChoice {
  return CHOICES.find((c) => c === raw) ?? "system";
}

export function isDark(choice: ThemeChoice, deviceIsDark: boolean): boolean {
  return choice === "dark" || (choice === "system" && deviceIsDark);
}

function readChoice(): ThemeChoice {
  if (chosen) return chosen;
  try {
    return parseTheme(window.localStorage.getItem(THEME_KEY));
  } catch {
    return "system";
  }
}

function apply() {
  document.documentElement.classList.toggle(
    "dark",
    isDark(readChoice(), window.matchMedia(DARK).matches),
  );
  listeners.forEach((fn) => fn());
}

export function setTheme(choice: ThemeChoice) {
  chosen = choice;
  try {
    window.localStorage.setItem(THEME_KEY, choice);
  } catch {
    /* storage blocked: the choice lasts until the tab is closed */
  }
  apply();
}

function subscribe(fn: () => void) {
  // Another tab, or the chart shown in a frame, changed the choice.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== THEME_KEY) return;
    chosen = null;
    apply();
  };
  const device = window.matchMedia(DARK);
  listeners.add(fn);
  window.addEventListener("storage", onStorage);
  device.addEventListener("change", apply);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
    device.removeEventListener("change", apply);
  };
}

/** The viewer's choice; "system" on the server and until the page has hydrated. */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, readChoice, () => "system");
}

/** Runs in <head> before anything is painted, so a dark page never flashes white. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)})}catch(e){}
if(t==="dark"||(t!=="light"&&matchMedia(${JSON.stringify(DARK)}).matches))document.documentElement.classList.add("dark")`;
