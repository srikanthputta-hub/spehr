import { expect, type Locator, type Page } from "@playwright/test";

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
  { path: "/tasks", title: "Tasks" },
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
