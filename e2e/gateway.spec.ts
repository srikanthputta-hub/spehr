import { expect, test } from "./fixtures";
import { open } from "./helpers";

const ROLES: [label: RegExp, path: string, landing: RegExp][] = [
  [/Admissions \/ Reception/, "/admissions-board", /Admissions/],
  [/Registered Nurse/, "/nursing-board", /Status Board/],
  [/Attending Physician/, "/physician-board", /Physician Workspace/],
  [/Clinical Ancillary Services/, "/ancillary-services", /Ancillary Services/],
  [/Clinical Site Manager/, "/admin-dashboard", /Admin Workspace/],
  [/Corporate Finance/, "/finance-board", /Finance & Accounts/],
  [/Command Center/, "/system-admin", /Feature Controls/],
];

test("the gateway offers seven roles and waits for a choice", async ({ page }) => {
  await open(page, "/");
  await page.getByRole("button", { name: /Clinical Workspace/ }).click();
  await expect(page.getByRole("button", { name: /Launch/ })).toBeDisabled();
  await page.getByRole("combobox").first().click();
  await expect(page.getByRole("option")).toHaveCount(ROLES.length);
});

for (const [label, path, landing] of ROLES) {
  test(`${path} is where its role lands`, async ({ page }) => {
    await open(page, "/");
    await page.getByRole("button", { name: /Clinical Workspace/ }).click();
    await page.getByRole("combobox").first().click();
    await page.getByRole("option", { name: label }).click();
    await page.getByRole("button", { name: /Launch/ }).click();
    await expect(page).toHaveURL(new RegExp(`${path}(\\?|$)`));
    await expect(page.getByRole("button", { name: /Launch/ })).toHaveCount(0);
    await expect(page.getByRole("main").getByText(landing).first()).toBeVisible();
  });
}
