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
      await page.getByRole("button", { name: /^Actions for .*Marcus/ }).click();
      await page.getByRole("menuitem", { name: /^Discharge/ }).click();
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
        .getByRole("table", { name: "Invoices awaiting payment" })
        .getByRole("row")
        .nth(1)
        .click();
      await page.getByRole("button", { name: "Print statement" }).click();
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
