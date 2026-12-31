import { expect, test, type Page } from "./fixtures";
import {
  chartTool,
  expectDialogFits,
  open,
  openBooking,
  openChart,
  openStrokeSet,
} from "./helpers";
import { DIABETIC } from "./mock/data";

/** Each opens one dialog. */
const DIALOGS: { name: string; open: (page: Page) => Promise<void> }[] = [
  {
    name: "discharge from the chart",
    open: async (page) => {
      await openChart(page, DIABETIC.mrn);
      await chartTool(page, "Discharge").click();
    },
  },
  {
    name: "chart workload",
    open: async (page) => {
      await openChart(page, DIABETIC.mrn);
      await page.getByRole("button", { name: /^Workload/ }).click();
    },
  },
  {
    name: "discharge from the nursing board",
    open: async (page) => {
      await open(page, "/nursing-board");
      await page.getByRole("button", { name: /^Discharge Marcus/ }).click();
    },
  },
  {
    name: "book appointment",
    open: async (page) => {
      await openBooking(page);
    },
  },
  {
    name: "invoice",
    open: async (page) => {
      await open(page, "/finance-board");
      await page
        .getByRole("button", { name: /View Invoice/ })
        .first()
        .click();
    },
  },
  {
    name: "order basket",
    open: async (page) => {
      await openChart(page, DIABETIC.mrn);
      await chartTool(page, "Orders").click();
    },
  },
  {
    name: "stroke order set",
    open: async (page) => {
      await openStrokeSet(page);
    },
  },
];

for (const d of DIALOGS) {
  test(`${d.name}: fits a 530 px high window and scrolls inside`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 530 });
    await d.open(page);
    await expectDialogFits(page, page.getByRole("dialog"));
  });

  test(`${d.name}: closes on Esc`, async ({ page }) => {
    await d.open(page);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}

test("chart workload that cannot be read says why, and Retry reads it", async ({
  page,
  problems,
}) => {
  await openChart(page, DIABETIC.mrn);
  let down = true;
  await page.route("**/rest/v1/medication_orders*", (route) =>
    down
      ? route.fulfill({
          status: 402,
          json: { message: "exceed_egress_quota" },
          headers: { "access-control-allow-origin": "*" },
        })
      : route.fallback(),
  );
  await page.getByRole("button", { name: /^Workload/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText(
    "The pending orders could not be loaded. The database has reached its data limit.",
  );
  await expect(dialog).not.toContainText(/No pending|exceed_egress/);
  down = false;
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog).toContainText(/Pending Labs|No pending/);
  // The browser itself logs the refused requests.
  expect(problems.splice(0).filter((p) => !p.includes("status of 402"))).toEqual([]);
});
