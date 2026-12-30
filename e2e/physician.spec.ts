import { expect, test, type Page } from "./fixtures";
import { open } from "./helpers";
import { DIABETIC, HYPOXIC, PENICILLIN } from "./mock/data";

const patients = (page: Page) => page.getByRole("table", { name: "My patients" });
const row = (page: Page, last: string) =>
  patients(page).getByRole("row", { name: new RegExp(last) });
/** Selects a patient the way a click beside the name does. */
async function select(page: Page, p: { last: string; mrn: string }) {
  await row(page, p.last).getByText(p.mrn).click();
  const pane = page.getByRole("region", { name: new RegExp(p.mrn) });
  await expect(pane).toBeVisible();
  return pane;
}

test("nobody is selected for orders until a patient is chosen", async ({ page }) => {
  await open(page, "/physician-board");
  await expect(row(page, PENICILLIN.last)).toBeVisible();
  await expect(patients(page).locator("[aria-current]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Orders/ })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Search orders" })).toHaveCount(0);
});

test("the selected patient is summarised and ordered for beside the list", async ({ page }) => {
  await open(page, "/physician-board");
  const pane = await select(page, DIABETIC);
  await expect(page).toHaveURL(/physician-board/);
  await expect(pane).toContainText("Potassium");
  await expect(pane).toContainText("Repeat potassium in two hours");
  await pane.getByRole("button", { name: /^Orders/ }).click();
  await pane.getByRole("combobox", { name: "Search orders" }).fill("ampicillin");
  await pane
    .getByRole("option", { name: /ampicillin/i })
    .first()
    .click();
  await expect(pane.getByRole("region", { name: "Unsigned orders" })).toContainText(/ampicillin/i);

  // Another patient starts with an empty pane of their own; the unsigned order waits for the first.
  const other = await select(page, PENICILLIN);
  await other.getByRole("button", { name: "Orders", exact: true }).click();
  await expect(other.getByRole("region", { name: "Unsigned orders" })).toContainText("(0)");
  const again = await select(page, DIABETIC);
  await expect(again.getByRole("button", { name: "Orders (1 unsigned)" })).toBeVisible();
});

test("the list works from the keyboard, and the name opens the chart", async ({ page }) => {
  await open(page, "/physician-board");
  const rows = patients(page).locator("tbody tr");
  await expect(row(page, DIABETIC.last)).toBeVisible();
  await rows.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
  await row(page, DIABETIC.last).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/patient/${DIABETIC.mrn}`));
});

test("a critical result nobody acknowledged is marked in words", async ({ page }) => {
  await open(page, "/physician-board");
  await expect(row(page, DIABETIC.last)).toContainText("1 critical");
  await expect(row(page, PENICILLIN.last)).not.toContainText("critical");
});

test("an override needs the physician's own words", async ({ page, backend }) => {
  await open(page, "/physician-board");
  const pane = await select(page, PENICILLIN);
  const alerts = pane.getByRole("region", { name: "Medication alerts to decide" });
  await expect(alerts).toContainText(/Amoxicillin/);
  await alerts.getByRole("button", { name: /Override/ }).click();
  const confirm = alerts.getByRole("button", { name: "Override alert" });
  await expect(confirm).toBeDisabled();
  await alerts.getByRole("textbox").fill("Took amoxicillin last year without a reaction");
  await confirm.click();
  await expect(alerts).toHaveCount(0);
  const [write] = backend.writes.filter((w) => w.table === "clinical_safety_alerts");
  expect(write.rows[0]).toMatchObject({ status: "Overridden" });
  expect(String(write.rows[0].rationale)).toContain("Took amoxicillin last year");
});

test("a transfer is requested, never carried out as a discharge", async ({ page, backend }) => {
  await open(page, "/physician-board");
  const pane = await select(page, PENICILLIN);
  await expect(pane).toContainText("Penicillin (Hives)");

  await pane.getByRole("button", { name: /Discharge/ }).click();
  const discharge = page.getByRole("dialog", { name: /Discharge patient/ });
  await expect(discharge).toContainText("Discharge to Home");
  await expect(discharge).not.toContainText(/ICU|SNF/);
  await discharge.getByRole("button", { name: "Cancel" }).click();

  await pane.getByRole("button", { name: /Request transfer/ }).click();
  const transfer = page.getByRole("dialog", { name: /transfer/ });
  await expect(transfer).toContainText(PENICILLIN.mrn);
  await transfer.getByRole("textbox").fill("Needs a service this hospital does not have");
  await transfer.getByRole("button", { name: "Send request" }).click();
  await expect(transfer).toBeHidden();

  const [request] = backend.writes.filter((w) => w.table === "patient_transfers");
  expect(request.rows[0]).toMatchObject({
    patient_mrn: PENICILLIN.mrn,
    status: "Pending Approval",
  });
  expect(backend.calls.filter((c) => /discharge/.test(c.name))).toEqual([]);
  expect(backend.tables.patients.find((p) => p.mrn === PENICILLIN.mrn)?.status).toBe("Admitted");
});

test("the census shows the same alerts as the nursing board", async ({ page }) => {
  await open(page, "/physician-board");
  await expect(row(page, HYPOXIC.last)).toContainText("Hypoxia Alert");
});
