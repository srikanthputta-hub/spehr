import { expect, test } from "./fixtures";
import { open, ROUTES } from "./helpers";

// Every test in the suite also fails on a console error, an uncaught exception, an unhandled rejection or a request
// that nothing mocks (see fixtures.ts); here that is the point.
for (const { path, title } of ROUTES) {
  test(`${path} loads cleanly, titled "SPEHR · ${title}"`, async ({ page }) => {
    await open(page, path);
    await expect(page).toHaveTitle(`SPEHR · ${title}`);
    await expect(page.getByRole("main").first()).toBeVisible();
    await expect(page.getByText("This page didn't load")).toHaveCount(0);
    await page.waitForLoadState("networkidle");
  });
}

test("an unknown patient gets a message, not a crash", async ({ page }) => {
  await open(page, "/patient/MRN-000000");
  await expect(page.getByText("No patient with MRN MRN-000000.")).toBeVisible();
});
