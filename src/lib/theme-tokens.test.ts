import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MARK_PAIRS, TEXT_PAIRS, contrastRatio, readTokens, toLinearRgb } from "@/lib/theme-tokens";

const css = readFileSync("src/styles.css", "utf8");
const light = readTokens(css.slice(css.indexOf("* Colour tokens.")), ":root");
const themes = { light, dark: { ...light, ...readTokens(css, "  .dark") } } as const;

describe("contrast arithmetic", () => {
  it("matches the WCAG reference values", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
  });

  it("reads oklch the way a browser does", () => {
    const [r, g, b] = toLinearRgb("oklch(0.627955 0.257683 29.2339)"); // sRGB red
    expect(r).toBeCloseTo(1, 2);
    expect(g).toBeCloseTo(0, 2);
    expect(b).toBeCloseTo(0, 2);
    expect(() => toLinearRgb("red")).toThrow();
  });
});

describe.each(Object.entries(themes))("%s theme", (_name, tokens) => {
  const value = (t: string) => {
    if (t.startsWith("#")) return t;
    if (!tokens[t]) throw new Error(`Token --${t} is not defined`);
    return tokens[t];
  };

  it.each(TEXT_PAIRS)("%s on %s reads at 4.5:1", (text, surface) => {
    expect(contrastRatio(value(text), value(surface))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(MARK_PAIRS)("%s on %s is visible at 3:1", (mark, surface) => {
    expect(contrastRatio(value(mark), value(surface))).toBeGreaterThanOrEqual(3);
  });
});

it("the dark theme redefines every colour token of the light one", () => {
  const dark = readTokens(css, "  .dark");
  expect(Object.keys(light).filter((t) => !(t in dark))).toEqual([]);
});
