import { describe, expect, it } from "vitest";
import { THEME_KEY, THEME_SCRIPT, isDark, parseTheme } from "@/lib/theme";

/** Runs the head script as the browser would and says whether it chose dark. */
function runHeadScript(stored: string | null | Error, deviceIsDark: boolean): boolean {
  const classes = new Set<string>();
  new Function("localStorage", "matchMedia", "document", THEME_SCRIPT)(
    {
      getItem: (k: string) => {
        if (stored instanceof Error) throw stored;
        return k === THEME_KEY ? stored : null;
      },
    },
    () => ({ matches: deviceIsDark }),
    { documentElement: { classList: classes } },
  );
  return classes.has("dark");
}

describe("theme choice", () => {
  it.each([
    [null, true],
    [null, false],
    ["light", true],
    ["dark", false],
    ["system", true],
    ["nonsense", false],
  ])("stored %s with a dark device %s: the head script and the app agree", (stored, device) => {
    expect(runHeadScript(stored, device)).toBe(isDark(parseTheme(stored), device));
  });

  it("follows the device when storage is blocked", () => {
    expect(runHeadScript(new Error("blocked"), true)).toBe(true);
    expect(runHeadScript(new Error("blocked"), false)).toBe(false);
  });
});
