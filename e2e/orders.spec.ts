import { expect, test, type Page } from "./fixtures";
import { openChart } from "./helpers";
import type { Backend } from "./mock/backend";
import { DIABETIC, PENICILLIN, STROKE } from "./mock/data";

/** Opens the order basket and adds one drug to it. */
async function addDrug(page: Page, name: string) {
  await page.getByRole("button", { name: "Orders", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Orders/ });
  await dialog.getByRole("combobox", { name: "Search orders" }).fill(name);
  await dialog
    .getByRole("option", { name: new RegExp(`Medication.*${name}`, "is") })
    .first()
    .click();
  return dialog;
}
const orders = (backend: Backend) =>
  backend.writes.filter((w) => w.method === "POST" && /_orders$/.test(w.table));

test("adding ampicillin for a penicillin allergy warns at once, and signing needs a reason", async ({
  page,
  backend,
}) => {
  // Not amoxicillin: an order for it is already waiting, and a duplicate cannot be signed whatever the reason.
  await openChart(page, PENICILLIN.mrn);
  const dialog = await addDrug(page, "ampicillin");
  await expect(dialog.getByRole("alert").first()).toContainText(/Penicillin/);
  await dialog.getByRole("button", { name: /Review and sign/ }).click();
  const sign = dialog.getByRole("button", { name: /Sign all/ });
  await expect(sign).toBeDisabled();
  await dialog.getByRole("combobox", { name: /Override reason/ }).fill("Tolerated before");
  await expect(sign).toBeEnabled();
  expect(orders(backend)).toEqual([]);
});

test("the same drug raises nothing for a patient without the allergy", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  const dialog = await addDrug(page, "ampicillin");
  await expect(dialog.getByText("1 ready to sign")).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

const openStroke = async (page: Page) => {
  await openChart(page, STROKE.mrn);
  await page.getByRole("button", { name: /Acute Ischaemic Stroke/ }).click();
  return page.getByRole("dialog", { name: /Stroke/ });
};

test("stroke order set: 'Order selected' puts what is ticked in the basket, and signing orders it", async ({
  page,
  backend,
}) => {
  const set = await openStroke(page);
  const order = set.getByRole("button", { name: /^Order selected/ });
  await expect(order).toBeDisabled();
  await set.getByRole("checkbox", { name: /Glucose/ }).check();
  await order.click();
  const basket = page.getByRole("dialog", { name: /Orders/ });
  await expect(basket.getByText("1 ready to sign")).toBeVisible();
  expect(orders(backend)).toEqual([]);
  await basket.getByRole("button", { name: /Review and sign/ }).click();
  await basket.getByRole("button", { name: /Sign all \(1\)/ }).click();
  await expect(basket.getByRole("region", { name: "Result of signing" })).toContainText("Glucose");
  expect(orders(backend).map((w) => w.table)).toEqual(["lab_orders"]);
  expect(orders(backend)[0].rows[0]).toMatchObject({
    patient_mrn: STROKE.mrn,
    loinc_code: "2345-7",
  });
});

test("stroke order set: aspirin before a head CT warns", async ({ page }) => {
  const dialog = await openStroke(page);
  await expect(dialog.getByRole("alert")).toContainText(/CT/);
  await dialog.getByRole("checkbox", { name: /Aspirin/ }).check();
  await expect(dialog.getByRole("button", { name: /^Order selected/ })).toBeDisabled();
});

test("stroke order set: dismissing needs a reason, which is recorded", async ({
  page,
  backend,
}) => {
  const dialog = await openStroke(page);
  await dialog.getByRole("button", { name: /Dismiss/ }).click();
  const confirm = dialog.getByRole("button", { name: /Confirm dismissal/ });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/Why is this protocol not needed/).fill("Goals of care");
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  expect(backend.writes.find((w) => w.table === "cds_overrides")?.rows[0]).toMatchObject({
    mrn: STROKE.mrn,
    reason: "Goals of care",
  });
});
