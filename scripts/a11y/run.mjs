/**
 * Runs axe-core on the key screens with invented data and reports React hydration errors.
 *
 *   NITRO_PRESET=node-server npm run build && PORT=4173 node .output/server/index.mjs &
 *   node scripts/a11y/run.mjs [--url http://localhost:4173] [--theme light|dark] [--json out.json] [--shots dir]
 *
 * Playwright is not a dependency of this repository. It is taken from PLAYWRIGHT_DIR (a node_modules folder), or from
 * the usual lookup when it is installed locally. Exits with 1 when a serious or critical finding remains.
 */
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { mockSupabase } from "./mock-supabase.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const require = createRequire(import.meta.url);
const { chromium } = createRequire(
  process.env.PLAYWRIGHT_DIR ? `${process.env.PLAYWRIGHT_DIR}/x.js` : import.meta.url,
)("playwright");
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

const base = arg("url", "http://localhost:4173");
const themes = arg("theme", "light,dark").split(",");
const shots = arg("shots", "");
const widths = arg("widths", "1440").split(",").map(Number);
const ROUTES = [
  ["hub", "/"],
  ["admissions", "/admissions-board"],
  ["nursing", "/nursing-board"],
  ["physician", "/physician-board"],
  ["lab", "/lab-board"],
  ["pharmacy", "/pharmacy-queue"],
  ["radiology", "/radiology-board"],
  ["finance", "/finance-board"],
  ["users", "/system-admin?tab=users"],
  ["audit", "/system-admin?tab=audit"],
  ["library", "/system-admin?tab=dictionary"],
  ["manager", "/admin-dashboard"],
  ["ancillary", "/ancillary-services"],
  ["census", "/admissions-board?tab=roster"],
  ["scheduling", "/admissions-board?tab=scheduling"],
  ["worklists", "/worklists"],
  ["chart", "/patient/MRN-100482"],
  ["print-mar", "/print/MRN-100482?doc=mar"],
  ["print-results", "/print/MRN-100482?doc=results"],
];
const only = arg("only", "");
const routes = only ? ROUTES.filter(([n]) => only.split(",").includes(n)) : ROUTES;

const browser = await chromium.launch();
const report = [];
if (shots) mkdirSync(shots, { recursive: true });
for (const theme of themes) {
  for (const width of widths) {
    for (const [name, path] of routes) {
      const context = await browser.newContext({
        viewport: { width, height: width < 700 ? 844 : 900 },
        colorScheme: theme,
        timezoneId: "America/New_York",
        reducedMotion: "reduce",
        hasTouch: width < 700,
        isMobile: width < 700,
      });
      const page = await context.newPage();
      const hydration = [];
      page.on("pageerror", (e) => hydration.push(e.message.slice(0, 200)));
      await mockSupabase(page);
      await page.goto(base + path, { waitUntil: "load" });
      await page.waitForTimeout(3500);
      if (shots) await page.screenshot({ path: `${shots}/${name}-${theme}-${width}.png` });
      const facts = await page.evaluate(() => ({
        h1: document.querySelectorAll("h1").length,
        main: document.querySelectorAll("main").length,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }));
      await page.evaluate(axeSource);
      const { violations } = await page.evaluate(() =>
        window.axe.run(document, {
          runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
          resultTypes: ["violations"],
        }),
      );
      report.push({
        name,
        theme,
        width,
        ...facts,
        hydration,
        violations: violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          nodes: v.nodes.length,
          sample: v.nodes.slice(0, 40).map((n) => ({
            target: n.target.join(" "),
            html: n.html.slice(0, 220),
            why: (n.any[0] ?? n.all[0] ?? n.none[0])?.message?.slice(0, 200),
          })),
        })),
      });
      const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      console.log(
        `${name} ${theme} ${width}: ${bad.map((v) => `${v.id}(${v.impact}) x${v.nodes.length}`).join(", ") || "no serious or critical finding"}` +
          ` | h1=${facts.h1} main=${facts.main} overflow=${facts.overflow}` +
          (hydration.length ? ` | page errors: ${hydration.join(" / ")}` : ""),
      );
      await context.close();
    }
  }
}
await browser.close();
if (arg("json", "")) writeFileSync(arg("json", ""), JSON.stringify(report, null, 1));
const failed = report.some(
  (r) => r.hydration.length || r.violations.some((v) => ["serious", "critical"].includes(v.impact)),
);
process.exit(failed ? 1 : 0);
