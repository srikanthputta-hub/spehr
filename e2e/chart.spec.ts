import { expect, test } from "./fixtures";
import { chartTool, expectNoSidewaysScroll, open, openChart } from "./helpers";
import { DIABETIC, HYPOXIC, PENICILLIN, STROKE } from "./mock/data";

for (const width of [390, 1024, 1440]) {
  test(`the banner says who and what allergy at ${width} px, with no sideways scroll`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openChart(page, PENICILLIN.mrn);
    const banner = page.getByRole("region", { name: "Patient banner" });
    for (const text of [/Fenwick, Tobias/, PENICILLIN.mrn, /Penicillin/])
      await expect(banner.getByText(text).filter({ visible: true }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expectNoSidewaysScroll(page);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(banner).toBeInViewport();
  });
}

test("a chart opens from the census", async ({ page }) => {
  await open(page, "/nursing-board");
  await page
    .getByRole("table", { name: "Unit census" })
    .getByRole("link", { name: "Marlowe, Edith" })
    .click();
  await expect(page).toHaveURL(new RegExp(STROKE.mrn));
  await expect(page.getByRole("region", { name: "Patient banner" })).toContainText(
    "Marlowe, Edith",
  );
});

test("chart search finds a result and a note, and opens the section", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  const box = page.getByRole("searchbox", { name: "Search this chart" });
  await box.fill("insulin");
  await expect(page.getByRole("button", { name: /Progress Note.*insulin/s })).toBeVisible();
  await box.fill("potassium 6.9");
  await page.getByRole("button", { name: /Potassium.*Results/s }).click();
  await expect(page.getByRole("row", { name: /Potassium.*6\.9.*CRITICAL/s })).toBeVisible();
  await box.fill("zzzz");
  await expect(page.getByText(/No matches for/)).toBeVisible();
});

test("the discharge summary starts empty, and every check and a reason are needed", async ({
  page,
}) => {
  await openChart(page, HYPOXIC.mrn);
  await chartTool(page, "Discharge").click();
  const dialog = page.getByRole("dialog", { name: /Discharge patient/i });
  await expect(dialog.getByLabel(/Discharge summary/)).toHaveValue("");
  const confirm = dialog.getByRole("button", { name: "Discharge", exact: true });
  await dialog.getByLabel(/Reason for discharge/).fill("Goals met");
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/Follow-up: with whom/).fill("Dr. Patel in one week");
  const checks = dialog.getByRole("checkbox");
  await expect(checks).toHaveCount(4);
  for (const check of await checks.all()) {
    await expect(confirm).toBeDisabled();
    await check.click();
    await expect(check).toBeChecked();
  }
  await expect(confirm).toBeEnabled();
});

test("a critical result nobody has acknowledged blocks the discharge", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  await chartTool(page, "Discharge").click();
  const dialog = page.getByRole("dialog", { name: /Discharge patient/i });
  await expect(dialog.getByRole("alert")).toContainText(/blocked.*Potassium/);
});
