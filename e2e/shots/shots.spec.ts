import { test as base } from "../fixtures";
import type { Locator, Page } from "@playwright/test";
import { chartTool, open } from "../helpers";
import { fillCensus } from "./census";
import { fillOffice } from "./office";

/**
 * Pictures of every screen with a full census, for judging the look: `npm run shots`. Not a test: nothing is asserted.
 * SHOTS_DIR says where they go, SHOTS_ONLY (a pattern) which ones, SHOTS_SCALE how sharp (2 for people).
 */
const RICH = "/patient/MRN-100002";
const SCREENS: [name: string, path: string, role?: string][] = [
  ["gateway", "/"],
  ["nursing-board", "/nursing-board", "RN"],
  ...["critical", "medication", "shift", "tasks", "pharmacy", "handoff"].map(
    (s) => [`worklists-${s}`, `/worklists?tab=${s}`, "RN"] as [string, string, string],
  ),
  ["tasks", "/tasks", "RN"],
  ["physician-board", "/physician-board", "MD"],
  ["physician-patient", "/physician-board", "MD"],
  ["physician-orders", "/physician-board", "MD"],
  ["order-dialog", RICH, "MD"],
  ["chart-summary", RICH, "MD"],
  ...[
    "laboratory",
    "vitals",
    "imaging",
    "microbiology",
    "mar",
    "order-list",
    "provider-notes",
    "nursing",
    "problems",
    "timeline",
    "demographics",
  ].map((s) => [`chart-${s}`, `${RICH}#${s}`, "MD"] as [string, string, string]),
  ["admissions-home", "/admissions-board", "Reception"],
  ...["admit", "roster", "scheduling", "beds"].map(
    (s) =>
      [`admissions-${s}`, `/admissions-board?tab=${s}`, "Reception"] as [string, string, string],
  ),
  ["ancillary", "/ancillary-services", "Ancillary"],
  ["pharmacy", "/pharmacy-queue", "Ancillary"],
  ["lab", "/lab-board", "Ancillary"],
  ["radiology", "/radiology-board", "Ancillary"],
  ["finance", "/finance-board", "Finance"],
  ["site-manager", "/admin-dashboard", "Admin"],
  ["analytics-info", "/analytics?view=info", "Admin"],
  ["analytics-visuals", "/analytics?view=visuals", "Admin"],
  ...["users", "audit", "analytics", "dictionary", "fhir_interop"].map(
    (s) => [`admin-${s}`, `/system-admin?tab=${s}`, "EHR"] as [string, string, string],
  ),
  ["admin-controls", "/system-admin", "EHR"],
];
/** What a person does before the picture, for screens that start with nothing selected. */
const FIRST: Record<string, (page: Page) => Promise<void>> = {
  "physician-patient": async (page) => {
    await page.getByRole("table", { name: "My patients" }).getByText("MRN-100002").click();
  },
  "physician-orders": async (page) => {
    const pane = page.getByRole("region", { name: /MRN-100002/ });
    await page.getByRole("table", { name: "My patients" }).getByText("MRN-100002").click();
    await pane.getByRole("button", { name: /^Orders/ }).click();
    await addOrders(page, pane);
  },
  "order-dialog": async (page) => {
    await chartTool(page, "Orders").click();
    await addOrders(page, page.getByRole("dialog", { name: /Orders/ }));
  },
};
async function addOrders(page: Page, box: Locator) {
  for (const name of ["ampicillin", "magnesium", "chest"]) {
    await box.getByRole("combobox", { name: "Search orders" }).fill(name);
    await page.clock.runFor(400);
    await box.getByRole("option").first().click();
  }
  await page.clock.runFor(1500);
}
const SIZES = { desktop: [1440, 900], phone: [390, 844] } as const;
const only = new RegExp(process.env.SHOTS_ONLY ?? ".");
/** 2 for pictures people will look at. */
const scale = Number(process.env.SHOTS_SCALE ?? 1);
const dir = process.env.SHOTS_DIR ?? "e2e-results/shots";

const test = base.extend({
  // The shared fixture fails on console errors; a picture of a broken screen is still wanted.
  // eslint-disable-next-line no-empty-pattern
  problems: async ({}, provide) => provide([]),
});

test.use({ deviceScaleFactor: scale });

for (const [name, path, role] of SCREENS) {
  if (!only.test(name)) continue;
  test(name, async ({ page, backend }) => {
    fillCensus(backend.tables);
    fillOffice(backend.tables);
    await page.addInitScript((r) => {
      localStorage.setItem("spehr.theme", "light");
      if (r) localStorage.setItem("spehr.activeRole", r);
    }, role);
    await open(page, path);
    // Some screens never stop asking, so this is a limit, not a condition.
    await page.waitForLoadState("networkidle", { timeout: 2500 }).catch(() => {});
    await page.clock.runFor(1500);
    await FIRST[name]?.(page);
    await page.clock.runFor(500);
    await page.evaluate(() => document.fonts.ready);
    for (const [size, [width, height]] of Object.entries(SIZES)) {
      await page.setViewportSize({ width, height });
      for (const theme of ["light", "dark"]) {
        // As another tab of the same browser would: the app follows the stored choice.
        await page.evaluate((t) => {
          localStorage.setItem("spehr.theme", t);
          window.dispatchEvent(new StorageEvent("storage", { key: "spehr.theme", newValue: t }));
        }, theme);
        await page.clock.runFor(400);
        await page.screenshot({ path: `${dir}/${name}-${size}-${theme}.png` });
      }
    }
  });
}
