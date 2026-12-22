import { expect, test, type Page } from "./fixtures";
import { openChart } from "./helpers";
import { DIABETIC, PENICILLIN, STROKE } from "./mock/data";

async function pickDrug(page: Page, name: string) {
  await page.getByRole("button", { name: "Orders", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /order/i });
  await dialog.getByRole("button", { name: "Medication", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Drug" }).fill(name.slice(0, 6));
  await dialog.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  return dialog;
}

test("choosing amoxicillin for a penicillin allergy warns at once and asks for a reason", async ({
  page,
  backend,
}) => {
  await openChart(page, PENICILLIN.mrn);
  const dialog = await pickDrug(page, "Amoxicillin");
  await expect(dialog.getByRole("alert")).toContainText(/Penicillin/);
  const order = dialog.getByRole("button", { name: /Order$/ });
  await expect(order).toBeDisabled();
  expect(backend.writes.filter((w) => w.table === "medication_orders")).toEqual([]);
  await dialog.getByRole("textbox", { name: "Override reason" }).fill("Tolerated in 2024");
  await expect(order).toBeEnabled();
});

test("the same drug raises nothing for a patient without the allergy", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  const dialog = await pickDrug(page, "Amoxicillin");
  await expect(dialog.getByRole("button", { name: /Submit Order/ })).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

const openStroke = async (page: Page) => {
  await openChart(page, STROKE.mrn);
  await page.getByRole("button", { name: /Acute Ischaemic Stroke/ }).click();
  return page.getByRole("dialog", { name: /Stroke/ });
};

test("stroke order set: 'Order selected' orders what is ticked and nothing else", async ({
  page,
  backend,
}) => {
  const dialog = await openStroke(page);
  const order = dialog.getByRole("button", { name: /^Order selected/ });
  await expect(order).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /Glucose/ }).check();
  await order.click();
  await expect(dialog.getByText(/· done/)).toHaveCount(1);
  const placed = backend.writes.filter((w) => w.method === "POST" && /_orders$/.test(w.table));
  expect(placed.map((w) => w.table)).toEqual(["lab_orders"]);
  expect(placed[0].rows[0]).toMatchObject({ patient_mrn: STROKE.mrn, loinc_code: "2345-7" });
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
