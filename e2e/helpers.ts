import { expect, type Locator, type Page } from "@playwright/test";
import { STROKE } from "./mock/data";

/** Every page and the name in its tab title. */
export const ROUTES: { path: string; title: string }[] = [
  { path: "/", title: "Network Hub" },
  { path: "/admissions-board", title: "Admissions Desk" },
  { path: "/nursing-board", title: "Status Board" },
  { path: "/physician-board", title: "Physician Workspace" },
  { path: "/ancillary-services", title: "Ancillary Services" },
  { path: "/pharmacy-queue", title: "Pharmacy" },
  { path: "/lab-board", title: "Laboratory" },
  { path: "/radiology-board", title: "Radiology" },
  { path: "/admin-dashboard", title: "Site Manager" },
  { path: "/finance-board", title: "Finance" },
  // The old task list opens the worklists.
  { path: "/tasks", title: "Worklists" },
  { path: "/worklists", title: "Worklists" },
  { path: "/analytics", title: "Network Analytics" },
  { path: "/system-admin", title: "Command Center" },
  { path: "/patient/MRN-100002", title: "Patient Chart" },
];

export const chart = (mrn: string) => `/patient/${mrn}`;

/**
 * Opens a page and waits until React has taken over the server's markup: a click before that does nothing. React
 * marks the elements it owns with a "__reactFiber$…" key.
 */
export async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForFunction(() =>
    [...document.body.querySelectorAll("*")].some((el) =>
      Object.keys(el).some((k) => k.startsWith("__reactFiber$")),
    ),
  );
}

export async function openChart(page: Page, mrn: string) {
  await open(page, chart(mrn));
  await expect(page.getByRole("region", { name: "Patient banner" })).toBeVisible();
}

/** The chart's toolbar comes before its tabs, and some names are in both. */
export const chartTool = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).first();

/** The order set suggested for the stroke patient, from her chart. */
export async function openStrokeSet(page: Page) {
  await openChart(page, STROKE.mrn);
  await page
    .getByRole("button", { name: /Acute Ischaemic Stroke/ })
    .first()
    .click();
  return page.getByRole("dialog", { name: /Stroke/ });
}

/** A tab of the admissions desk or of the command center. */
export const pageTab = (page: Page, name: string | RegExp) =>
  page
    .getByRole("navigation", { name: /Admissions desk|System administration/ })
    .getByRole("button", { name });

/** The facility selector in the page header. */
export const chooseFacility = (page: Page, name: string) =>
  page
    .getByRole("combobox", { name: /facility/i })
    .first()
    .selectOption(name);

/** The role menu in the page header. */
export async function switchRole(page: Page, name: RegExp) {
  await page.getByRole("button", { name: "Switch Role" }).click();
  await page.getByRole("menuitem", { name }).click();
}

export async function openBooking(page: Page) {
  await open(page, "/admissions-board");
  await pageTab(page, "Scheduling").click();
  await page.getByRole("button", { name: /Book Appointment/ }).click();
  return page.getByRole("dialog", { name: /Book Appointment/ });
}

/** The page itself must not scroll sideways; a table inside it may. */
export async function expectNoSidewaysScroll(page: Page) {
  const extra = () =>
    page.evaluate(() => {
      const root = document.scrollingElement ?? document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });
  await expect.poll(extra, { message: "pixels the page is wider than the window" }).toBeLessThan(2);
}

/** A dialog stays inside the window, and its last button can be reached. */
export async function expectDialogFits(page: Page, dialog: Locator) {
  const height = page.viewportSize()!.height;
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return !!box && box.y >= -1 && box.y + box.height <= height + 1;
    })
    .toBe(true);
  const last = dialog.getByRole("button").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
}
