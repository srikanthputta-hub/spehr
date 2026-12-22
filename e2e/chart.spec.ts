import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll, open, openChart } from "./helpers";
import { DIABETIC, PENICILLIN, STROKE } from "./mock/data";

for (const width of [390, 1024, 1440]) {
  test(`the banner says who and what allergy at ${width} px, with no sideways scroll`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openChart(page, PENICILLIN.mrn);
    const banner = page.getByRole("region", { name: "Patient banner" });
    for (const text of [/Tobias Fenwick/, PENICILLIN.mrn, /Penicillin/])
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
    .getByRole("row", { name: STROKE.mrn })
    .getByRole("link", { name: /Open Chart/ })
    .click();
  await expect(page).toHaveURL(new RegExp(STROKE.mrn));
  await expect(page.getByRole("region", { name: "Patient banner" })).toContainText("Edith Marlowe");
});

test("chart search finds a result and a note, and opens the section", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  const box = page.getByRole("searchbox", { name: "Search this chart" });
  await box.fill("insulin");
  await expect(page.getByRole("button", { name: /Progress Note.*insulin/s })).toBeVisible();
  await box.fill("potassium 6.9");
  await page.getByRole("button", { name: /Potassium.*Results/s }).click();
  await expect(page.getByRole("row", { name: /Potassium.*2823-3.*CRITICAL/s })).toBeVisible();
  await box.fill("zzzz");
  await expect(page.getByText(/No matches for/)).toBeVisible();
});

test("the discharge summary starts empty and needs both checks", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  await page.getByRole("button", { name: "Discharge", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Discharge Patient/ });
  await expect(dialog.getByRole("textbox").first()).toHaveValue("");
  const confirm = dialog.getByRole("button", { name: /Confirm Discharge/ });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /results reviewed/ }).check();
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /reconciled/ }).check();
  await expect(confirm).toBeEnabled();
});
