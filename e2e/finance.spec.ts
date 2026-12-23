import { expect, test } from "./fixtures";
import { open } from "./helpers";
import { HYPOXIC } from "./mock/data";

const MONEY = /^\$\d{1,3}(,\d{3})*\.\d{2}$/;
const WHEN = /\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} UTC/;
/** 12/21/2026, 2026-12-21, Dec 21, 2026, and a 12-hour clock: how dates look when a screen formats its own. */
const OTHER_DATE =
  /\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2} \d{1,2}, \d{4}|\d:\d{2} [AP]M/;

test("invoices write money and dates one way, in the list and on the bill", async ({ page }) => {
  await open(page, "/finance-board");
  const row = page.getByRole("row").filter({ hasText: `INV-${HYPOXIC.mrn.slice(4)}` });
  await expect(row).toContainText("$1,508.85");
  await expect(row).toContainText("21 Dec 2026, 18:34 UTC");

  const check = async () => {
    const text = await page.getByRole("main").innerText();
    for (const amount of text.match(/[$][\d.,]*\d/g) ?? []) expect(amount).toMatch(MONEY);
    expect(text).toMatch(WHEN);
    expect(text).not.toMatch(OTHER_DATE);
  };
  await check();
  await page.getByRole("button", { name: /^Settled/ }).click();
  await expect(page.getByRole("row").filter({ hasText: "$1,296.75" }).first()).toBeVisible();
  await check();

  await page.getByRole("button", { name: /^Active/ }).click();
  await row.getByRole("button", { name: /View Invoice/ }).click();
  const bill = page.getByRole("dialog", { name: /Invoice/ });
  await expect(bill.getByText("$1,275.00")).toBeVisible();
  await expect(bill.getByText("$1,508.85").first()).toBeVisible();
});
