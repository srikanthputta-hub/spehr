import { expect, test } from "./fixtures";
import { open, switchRole } from "./helpers";

const ROLES: [label: RegExp, path: string, heading: RegExp][] = [
  [/Admissions \/ Reception/, "/admissions-board", /Admissions Desk/],
  [/Registered Nurse/, "/nursing-board", /Status Board/],
  [/Attending Physician/, "/physician-board", /Physician Workspace/],
  [/Clinical Pharmacist/, "/pharmacy-queue", /Pharmacy/],
  [/Laboratory Technician/, "/lab-board", /Lab/],
  [/Radiologist/, "/radiology-board", /Radiology/],
  [/Clinical Site Manager/, "/admin-dashboard", /Admin Workspace/],
  [/Corporate Finance/, "/finance-board", /Finance & Accounts/],
  [/Command Center/, "/system-admin", /Command Center/],
];

test("the gateway offers nine roles and waits for a choice", async ({ page }) => {
  await open(page, "/");
  await page.getByRole("button", { name: /Clinical Workspace/ }).click();
  await expect(page.getByRole("button", { name: /Launch/ })).toBeDisabled();
  await page.getByRole("combobox").first().click();
  await expect(page.getByRole("option")).toHaveCount(ROLES.length);
});

for (const [label, path, heading] of ROLES) {
  test(`${path} is where its role lands`, async ({ page }) => {
    await open(page, "/");
    await page.getByRole("button", { name: /Clinical Workspace/ }).click();
    await page.getByRole("combobox").first().click();
    await page.getByRole("option", { name: label }).click();
    await page.getByRole("button", { name: /Launch/ }).click();
    await expect(page).toHaveURL(new RegExp(`${path}(\\?|$)`));
    await expect(page.getByRole("button", { name: /Launch/ })).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  });
}

test("Switch Role opens the other workspace without going back to the gateway", async ({
  page,
}) => {
  await open(page, "/nursing-board");
  await switchRole(page, /Corporate Finance/);
  await expect(page).toHaveURL(/finance-board/);
  await expect(page.getByRole("heading", { level: 1, name: /Finance & Accounts/ })).toBeVisible();
});
