import { expect, test } from "./fixtures";
import { open } from "./helpers";
import { DATA_LIMIT, expectOnlyFailedReads, failReads } from "./failed-reads";
import { DISCHARGED, HYPOXIC } from "./mock/data";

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

test("a paid bill owes nothing and names nobody who did not process it", async ({ page }) => {
  await open(page, "/finance-board");
  await page.getByRole("button", { name: /^Settled/ }).click();
  const row = page.getByRole("row").filter({ hasText: DISCHARGED.mrn });
  // Total and action are on the screen without scrolling the table sideways.
  await expect(row.getByText("$1,296.75")).toBeInViewport({ ratio: 1 });
  const view = row.getByRole("button", { name: /View Invoice/ });
  await expect(view).toBeInViewport({ ratio: 1 });
  await view.click();
  const bill = page.getByRole("dialog", { name: /Invoice/ });
  await expect(bill.getByText(/BALANCE DUE/).locator("..")).toContainText("$0.00");
  await expect(bill.getByText("Paid in Full")).toHaveCount(1);
  await expect(bill.getByText(/Processed by/)).toContainText("Not recorded");
});

test("charge lines that cannot be read are an error, not an empty bill", async ({
  page,
  backend,
  problems,
}) => {
  await open(page, "/finance-board");
  const handle = backend.handle.bind(backend);
  let down = true;
  backend.handle = (req) =>
    down && req.url.includes("/fhir_charge_items")
      ? { ...handle(req), status: 500, body: JSON.stringify({ message: "database is down" }) }
      : handle(req);
  await page
    .getByRole("button", { name: /View Invoice/ })
    .first()
    .click();
  const bill = page.getByRole("dialog", { name: /Invoice/ });
  const error = bill.getByRole("alert");
  await expect(error).toContainText("The charge lines could not be loaded.");
  await expect(error).toContainText("This bill is not complete.");
  await expect(error).not.toContainText("database is down");
  await expect(bill.getByText(/ChargeItems \(0\)/)).toHaveCount(0);
  down = false;
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(error).toHaveCount(0);
  await expect(bill.getByText(/ChargeItems \([1-9]\d*\)/)).toBeVisible();
  // The browser itself logs the failed answers.
  const own = problems.splice(0);
  expect(own.filter((p) => !p.includes("status of 500"))).toEqual([]);
});

test("invoices that cannot be read say so once, in plain words, and can be read again", async ({
  page,
  backend,
  problems,
}) => {
  const up = failReads(backend, "fhir_invoices");
  await open(page, "/finance-board");
  const error = page.getByRole("alert").filter({ hasText: "The invoices could not be loaded." });
  await expect(error.first()).toContainText(DATA_LIMIT);
  await expect(page.getByText(/exceed_egress_quota/)).toHaveCount(0);
  // No pop-up repeats the box.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  up();
  await error.first().getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("row").filter({ hasText: "$1,508.85" })).toBeVisible();
  await expect(error).toHaveCount(0);
  expectOnlyFailedReads(problems);
});

test("portal activity that cannot be read is not called empty", async ({
  page,
  backend,
  problems,
}) => {
  const up = failReads(backend, "fhir_payment_notices");
  await open(page, "/finance-board");
  const error = page
    .getByRole("alert")
    .filter({ hasText: "The portal activity could not be loaded." });
  await expect(error).toContainText(DATA_LIMIT);
  await expect(page.getByText(/No portal activity yet/)).toHaveCount(0);
  up();
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(error).toHaveCount(0);
  await expect(page.getByText(/No portal activity yet/)).toHaveCount(0);
  expectOnlyFailedReads(problems);
});

test("no coverage gap is ruled out before the invoices are read", async ({ page, backend }) => {
  const release = backend.hold("fhir_invoices");
  await open(page, "/finance-board");
  await expect(page.getByRole("heading", { name: /Risk Adjustment Coverage Gaps/ })).toBeVisible();
  await expect(page.getByText(/No risk-adjustment coverage gaps/)).toHaveCount(0);
  release();
  await expect(page.getByRole("row").filter({ hasText: "$1,508.85" })).toBeVisible();
});
