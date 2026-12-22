import { expect, test, type Page } from "./fixtures";
import { expectDialogFits, open, openChart } from "./helpers";
import { DIABETIC, STROKE } from "./mock/data";

/** Each opens one dialog. `esc: false` marks the ones that ignore Escape on main; see the fixme below. */
const DIALOGS: { name: string; esc?: false; open: (page: Page) => Promise<void> }[] = [
  {
    name: "discharge from the chart",
    open: async (page) => {
      await openChart(page, DIABETIC.mrn);
      await page.getByRole("button", { name: "Discharge", exact: true }).click();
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
      await open(page, "/admissions-board");
      await page
        .getByRole("button", { name: /Scheduling/ })
        .first()
        .click();
      await page.getByRole("button", { name: /Book Appointment/ }).click();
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
    name: "new order",
    esc: false,
    open: async (page) => {
      await openChart(page, DIABETIC.mrn);
      await page.getByRole("button", { name: "Orders", exact: true }).click();
    },
  },
  {
    name: "stroke order set",
    esc: false,
    open: async (page) => {
      await openChart(page, STROKE.mrn);
      await page.getByRole("button", { name: /Acute Ischaemic Stroke/ }).click();
    },
  },
];

for (const d of DIALOGS) {
  test(`${d.name}: fits a 530 px high window and scrolls inside`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 530 });
    await d.open(page);
    await expectDialogFits(page, page.getByRole("dialog"));
  });

  const title = `${d.name}: closes on Esc`;
  const body = async ({ page }: { page: Page }) => {
    await d.open(page);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  // Not on main yet: OrdersDialog and CdsProtocolModal on the shared dialog frame (the order basket change).
  if (d.esc === false) test.fixme(title, body);
  else test(title, body);
}
