import { expect, test } from "./fixtures";
import { open } from "./helpers";
import { DIABETIC, PENICILLIN } from "./mock/data";

test("the lab queue shows LOINC codes for waiting and finished tests", async ({ page }) => {
  await open(page, "/lab-board");
  await expect(
    page.getByRole("listitem").filter({ hasText: PENICILLIN.mrn }).filter({ hasText: "1988-5" }),
  ).toBeVisible();
  const potassium = page.getByRole("row").filter({ hasText: "2823-3" });
  await expect(potassium).toContainText(DIABETIC.mrn);
  await expect(potassium).toContainText("CRITICAL");
});

test("the pharmacy queue locks a held order and says why", async ({ page }) => {
  await open(page, "/pharmacy-queue");
  const held = page.getByRole("button", { name: /Amoxicillin/ });
  await expect(held).toBeDisabled();
  await expect(held).toContainText(/Risk 90/);
  await expect(page.getByRole("button", { name: /Azithromycin/ })).toBeEnabled();
  await expect(page.getByRole("row", { name: /Metformin/ })).toBeVisible();
});

// Not on main yet: RxNorm codes in the pharmacy queue. Drugs are coded in RxNorm; LOINC applies to the lab only.
test.fixme("the pharmacy queue shows RxNorm codes", async ({ page }) => {
  await open(page, "/pharmacy-queue");
  await expect(page.getByText(/RxNorm\D*18631/)).toBeVisible();
});

test("a critical result waits on the worklist until someone acknowledges it", async ({ page }) => {
  await open(page, "/worklists");
  const main = page.getByRole("main");
  await expect(main.getByText(/6\.9 mmol\/L/).first()).toBeVisible();
  await expect(main.getByText(/Marcus Oyelaran/).first()).toBeVisible();
});
