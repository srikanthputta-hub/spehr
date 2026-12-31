import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures";
import { open } from "./helpers";
import { DATA_LIMIT, expectOnlyFailedReads, failReads } from "./failed-reads";

async function openDashboard(page: Page, search = "") {
  await open(page, `/analytics${search}`);
  const dashboard = page.getByTestId("network-dashboard");
  await expect(dashboard.getByText(/Live, updated/)).toBeVisible();
  return dashboard;
}
const pressed = { pressed: true } as const;

test("Information shows tables, Visuals shows charts", async ({ page }) => {
  const d = await openDashboard(page);
  await expect(d.getByRole("button", { name: "Information", ...pressed })).toBeVisible();
  await expect(d.getByRole("region", { name: /, table$/ }).first()).toBeVisible();
  await d.getByRole("button", { name: "Visuals" }).click();
  await expect(page).toHaveURL(/view=visuals/);
  await expect(d.locator("svg[role=img], svg.recharts-surface").first()).toBeVisible();
});

test("every dashboard page loads in both views", async ({ page }) => {
  const d = await openDashboard(page);
  const tabs = d.getByRole("tablist", { name: "Dashboard pages" }).getByRole("tab");
  await expect(tabs).toHaveCount(7);
  for (const view of ["Information", "Visuals"]) {
    await d.getByRole("button", { name: view }).click();
    for (const tab of await tabs.all()) {
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(d.locator("[aria-busy=true]")).toHaveCount(0);
      await expect(d.getByRole("alert")).toHaveCount(0);
      await expect(d.getByRole("tabpanel")).not.toBeEmpty();
    }
  }
});

test("filters go into the address, come back from it, and clear", async ({ page }) => {
  let d = await openDashboard(page);
  await d.getByRole("button", { name: "Last 12h" }).click();
  await d
    .getByRole("group", { name: "Facilities" })
    .getByRole("button", { name: "Memorial" })
    .click();
  await d.getByRole("combobox", { name: "Payer" }).selectOption("Medicare");
  await expect(page).toHaveURL(/win=12/);
  await expect(page).toHaveURL(/payer=Medicare/);
  d = await openDashboard(page, new URL(page.url()).search);
  await expect(d.getByRole("button", { name: "Last 12h", ...pressed })).toBeVisible();
  await expect(d.getByRole("button", { name: "Memorial", ...pressed }).first()).toBeVisible();
  await expect(d.getByRole("combobox", { name: "Payer" })).toHaveValue("Medicare");
  await d.getByRole("button", { name: "Clear filters" }).click();
  await expect(d.getByRole("button", { name: "All facilities", ...pressed })).toBeVisible();
});

test("a chart can be read as a table and downloaded as CSV", async ({ page }) => {
  const d = await openDashboard(page, "?view=visuals");
  const toggle = d.getByRole("button", { name: /^View as table: / }).first();
  const title = (await toggle.getAttribute("aria-label"))!.replace("View as table: ", "");
  await toggle.click();
  await expect(d.getByRole("region", { name: `${title}, table` })).toBeVisible();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    d.getByRole("button", { name: `Download CSV: ${title}` }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/\.csv$/);
  const lines = (await readFile(await file.path(), "utf8")).trim().split("\r\n");
  expect(lines.length).toBeGreaterThan(1);
});

test("the wall display opens, turns pages and closes on Esc", async ({ page }) => {
  const d = await openDashboard(page);
  await d.getByRole("button", { name: "Wall display" }).click();
  await expect(d.getByText(/1 of 7/)).toBeVisible();
  await d.getByRole("button", { name: "Next page" }).click();
  await expect(d.getByText(/2 of 7/)).toBeVisible();
  await d.getByRole("button", { name: "Pause" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(d.getByText(/3 of 7/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(d.getByRole("button", { name: "Wall display" })).toBeVisible();
});

test("the wall display keeps one key listener while it renders again", async ({ page }) => {
  await page.addInitScript(() => {
    const remove = document.removeEventListener.bind(document);
    const w = window as unknown as { keyListenersRemoved: number };
    w.keyListenersRemoved = 0;
    // Only the display's own listener: charts and toasts come and go with theirs.
    document.removeEventListener = ((type: string, ...rest: [EventListener]) => {
      if (type === "keydown" && String(rest[0]).includes("ArrowRight")) w.keyListenersRemoved++;
      remove(type, ...rest);
    }) as typeof document.removeEventListener;
  });
  const removed = () =>
    page.evaluate(() => (window as unknown as { keyListenersRemoved: number }).keyListenersRemoved);
  const d = await openDashboard(page);
  await d.getByRole("button", { name: "Wall display" }).click();
  await expect(d.getByText(/1 of 7/)).toBeVisible();
  const before = await removed();
  await d.getByRole("button", { name: "Next page" }).click();
  await expect(d.getByText(/2 of 7/)).toBeVisible();
  await d.getByRole("button", { name: "Pause" }).click();
  await expect(d.getByRole("button", { name: "Resume" })).toBeVisible();
  expect(await removed()).toBe(before);
  await page.keyboard.press("Escape");
  await expect(d.getByRole("button", { name: "Wall display" })).toBeVisible();
  expect(await removed()).toBe(before + 1);
});

test("a saved view survives a reload and restores its filters", async ({ page }) => {
  let d = await openDashboard(page, "?page=revenue&win=6");
  await d.getByRole("button", { name: "Views" }).click();
  await page.getByLabel("Name for the current view").fill("Six hours of revenue");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Six hours of revenue", exact: true }),
  ).toBeVisible();

  d = await openDashboard(page, "?page=flow&win=24");
  await expect(d.getByRole("tab", { name: "Capacity and flow" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await d.getByRole("button", { name: "Views" }).click();
  await page.getByRole("button", { name: "Six hours of revenue", exact: true }).click();
  await expect(d.getByRole("tab", { name: "Revenue cycle" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(d.getByRole("button", { name: "Last 6h", ...pressed })).toBeVisible();
});

test("admissions that cannot be read are an error with Retry, not an empty list", async ({
  page,
  backend,
  problems,
}) => {
  const handle = backend.handle.bind(backend);
  let down = true;
  // Only the list under the dashboard: the dashboard has its own message.
  backend.handle = (req) =>
    down && /\/patients\?/.test(req.url) && /chief_complaint/.test(decodeURIComponent(req.url))
      ? { ...handle(req), status: 402, body: JSON.stringify({ message: "exceed_egress_quota" }) }
      : handle(req);
  await open(page, "/analytics");
  const error = page.getByRole("alert").filter({ hasText: "The admissions could not be loaded." });
  await expect(error).toContainText(DATA_LIMIT);
  await expect(page.getByText(/No recent admissions/)).toHaveCount(0);
  await expect(page.getByText(/exceed_egress_quota/)).toHaveCount(0);
  down = false;
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(error).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Chief Complaint" })).toBeVisible();
  expectOnlyFailedReads(problems);
});
