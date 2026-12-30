import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { open } from "./helpers";
import { DISCHARGED, HYPOXIC } from "./mock/data";

const MONEY = /^\$\d{1,3}(,\d{3})*\.\d{2}$/;
const WHEN = /\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} UTC/;
/** 12/21/2026, 2026-12-21, Dec 21, 2026, and a 12-hour clock: how dates look when a screen formats its own. */
const OTHER_DATE =
  /\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2} \d{1,2}, \d{4}|\d:\d{2} [AP]M/;

const row = (page: Page, text: string) =>
  page
    .getByRole("table", { name: /invoices/i })
    .getByRole("row")
    .filter({ hasText: text });
const pane = (page: Page) => page.getByRole("region", { name: /^Invoice INV-/ });

test("invoices write money and dates one way, in the list, the pane and on the statement", async ({
  page,
}) => {
  await open(page, "/finance-board");
  const unpaid = row(page, `INV-${HYPOXIC.mrn.slice(4)}`);
  await expect(unpaid).toContainText("$1,508.85");
  await expect(unpaid).toContainText("Awaiting payment");
  await expect(unpaid).toContainText("4 h");

  const check = async (text: string) => {
    for (const amount of text.match(/[$][\d.,]*\d/g) ?? []) expect(amount).toMatch(MONEY);
    expect(text).toMatch(WHEN);
    expect(text).not.toMatch(OTHER_DATE);
  };
  await unpaid.click();
  await expect(pane(page).getByText("$1,275.00", { exact: true })).toBeVisible();
  await check(await page.getByRole("main").innerText());

  await pane(page).getByRole("button", { name: "Print statement" }).click();
  const bill = page.getByRole("dialog", { name: /Statement for invoice/ });
  await expect(bill).toContainText("21 Dec 2026, 18:34 UTC");
  await expect(bill.getByText("$1,275.00")).toBeVisible();
  await expect(bill.getByText("$1,508.85").first()).toBeVisible();
  await check(await bill.innerText());
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /^Paid/ }).click();
  await expect(row(page, "$1,296.75")).toBeVisible();
  await row(page, "$1,296.75").click();
  await expect(pane(page).getByText("Discharged")).toBeVisible();
  await check(await page.getByRole("main").innerText());
});

test("a paid bill owes nothing and names nobody who did not process it", async ({ page }) => {
  await open(page, "/finance-board");
  await page.getByRole("button", { name: /^Paid/ }).click();
  const paid = row(page, DISCHARGED.mrn);
  // Amount and status are on the screen without scrolling the table sideways.
  await expect(paid.getByText("$1,296.75")).toBeInViewport({ ratio: 1 });
  await expect(paid.getByText("$0.00")).toBeInViewport({ ratio: 1 });
  await expect(paid.getByRole("cell", { name: "Paid", exact: true })).toBeInViewport({ ratio: 1 });
  // The row opens from the keyboard too.
  await paid.focus();
  await page.keyboard.press("Enter");
  await expect(pane(page).getByText("Balance due").locator("..")).toContainText("$0.00");
  await expect(pane(page).getByText(/Processed by/)).toContainText("Not recorded");
  await pane(page).getByRole("button", { name: "Print statement" }).click();
  const bill = page.getByRole("dialog", { name: /Statement for invoice/ });
  await expect(bill.getByText("Balance due").locator("..")).toContainText("$0.00");
  await expect(bill).toContainText("SYNTHETIC DATA");
});

test("charge lines that cannot be read are an error, not an empty bill", async ({
  page,
  backend,
  problems,
}) => {
  await open(page, "/finance-board");
  await expect(row(page, HYPOXIC.mrn)).toBeVisible();
  const handle = backend.handle.bind(backend);
  let down = true;
  backend.handle = (req) =>
    down && req.url.includes("/fhir_charge_items")
      ? { ...handle(req), status: 500, body: JSON.stringify({ message: "database is down" }) }
      : handle(req);
  await row(page, HYPOXIC.mrn).click();
  const error = pane(page).getByRole("alert");
  await expect(error).toContainText("database is down");
  await expect(pane(page).getByText("Charges (0)")).toHaveCount(0);
  // Half a bill is not printed.
  const print = pane(page).getByRole("button", { name: "Print statement" });
  await expect(print).toBeDisabled();
  down = false;
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(error).toHaveCount(0);
  await expect(pane(page).getByText(/^Charges \([1-9]\d*\)$/)).toBeVisible();
  await expect(print).toBeEnabled();
  // The browser itself logs the failed answers.
  const own = problems.splice(0);
  expect(own.filter((p) => !p.includes("status of 500"))).toEqual([]);
});

test("portal payments that cannot be read are an error, not no payments", async ({
  page,
  backend,
  problems,
}) => {
  const handle = backend.handle.bind(backend);
  let down = true;
  backend.handle = (req) =>
    down && req.url.includes("/fhir_payment_notices")
      ? { ...handle(req), status: 500, body: JSON.stringify({ message: "database is down" }) }
      : handle(req);
  await open(page, "/finance-board");
  await page.getByRole("button", { name: "Portal payments" }).click();
  const error = page.getByRole("main").getByRole("alert");
  await expect(error).toContainText("database is down");
  await expect(page.getByText("No portal payments")).toHaveCount(0);
  down = false;
  await error.getByRole("button", { name: "Retry" }).click();
  const payment = page.getByRole("table", { name: "Portal payments" }).getByRole("row");
  await expect(payment.filter({ hasText: DISCHARGED.mrn })).toContainText("$1,296.75");
  const own = problems.splice(0);
  expect(own.filter((p) => !p.includes("status of 500"))).toEqual([]);
});
