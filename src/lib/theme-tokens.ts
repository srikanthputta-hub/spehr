/**
 * The colour pairs the app puts text on, and the arithmetic to check them. The token values themselves live in
 * src/styles.css; theme-tokens.test.ts reads them from there and checks every pair in both themes.
 */

export type Rgb = [number, number, number];

/** Linear-light sRGB of "oklch(L C H)" or "#rrggbb". Values outside the sRGB gamut are clipped, as a screen does. */
export function toLinearRgb(color: string): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
  }
  const ok = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(color.trim());
  if (!ok) throw new Error(`Unreadable colour: ${color}`);
  const [L, C, h] = ok.slice(1).map(Number);
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => Math.min(1, Math.max(0, v))) as Rgb;
}

const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** WCAG 2 contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(toLinearRgb(a)), luminance(toLinearRgb(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The custom properties declared in the first rule of `css` that starts with `selector`. */
export function readTokens(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`No rule for ${selector}`);
  const body = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
  );
}

const SURFACES = ["background", "card", "popover", "surface-2", "surface-3", "muted"];
const TONES = ["success", "warning", "critical", "info", "neutral"];

/** [text token, background token]: small text, so 4.5:1. A leading "#" is a literal colour. */
export const TEXT_PAIRS: [string, string][] = [
  ...["ink", "ink-2", "ink-3", "foreground", "muted-foreground", "navy-ink", "teal"].flatMap((t) =>
    SURFACES.map((s): [string, string] => [t, s]),
  ),
  ...TONES.flatMap((t): [string, string][] => [
    [t, `${t}-soft`],
    ...SURFACES.map((s): [string, string] => [t, s]),
  ]),
  ["violet-ink", "violet-soft"],
  ["violet-ink", "card"],
  ["teal", "teal-soft"],
  ["ink-2", "teal-soft"],
  ...TONES.map((t): [string, string] => ["ink-2", `${t}-soft`]),
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["destructive-foreground", "destructive"],
  ["#ffffff", "bar"],
  ["#ffffff", "navy"],
  ["#ffffff", "teal-fill"],
];

/** [mark token, background token]: focus rings and field borders, so 3:1. */
export const MARK_PAIRS: [string, string][] = [
  ...SURFACES.map((s): [string, string] => ["ring", s]),
  ["input", "background"],
  ["input", "card"],
];
