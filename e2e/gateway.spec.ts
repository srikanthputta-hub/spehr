import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { chooseInBar, open } from "./helpers";

const ROLES: [label: RegExp, path: string, heading: RegExp][] = [
  [/Admissions \/ Reception/, "/admissions-board", /Admissions Desk/],
  [/Registered Nurse/, "/nursing-board", /Status Board/],
  [/Attending Physician/, "/physician-board", /Physician Workspace/],
  [/Clinical Pharmacist/, "/pharmacy-queue", /Pharmacy/],
  [/Laboratory Technician/, "/lab-board", /Lab/],
  [/Radiologist/, "/radiology-board", /Radiology/],
  [/Clinical Site Manager/, "/admin-dashboard", /Site Operations/],
  [/Corporate Finance/, "/finance-board", /Finance & Accounts/],
  [/Command Center/, "/system-admin", /Command Center/],
];

/** From the first screen to the role list. */
async function toRoles(page: Page) {
  await open(page, "/");
  await page.getByRole("button", { name: /Clinical Workspace/ }).click();
}
async function choose(page: Page, label: RegExp) {
  await page.getByRole("combobox").first().click();
  await page.getByRole("option", { name: label }).click();
}

test("the gateway offers nine roles and waits for a choice", async ({ page }) => {
  await toRoles(page);
  await expect(page.getByRole("button", { name: /Launch/ })).toBeDisabled();
  await expect(page.getByLabel(/password/i)).toHaveCount(0);
  await page.getByRole("combobox").first().click();
  await expect(page.getByRole("option")).toHaveCount(ROLES.length);
});

for (const [label, path, heading] of ROLES) {
  test(`${path} is where its role lands`, async ({ page }) => {
    await toRoles(page);
    await choose(page, label);
    await page.getByRole("button", { name: /Launch/ }).click();
    await expect(page).toHaveURL(new RegExp(`${path}(\\?|$)`));
    await expect(page.getByRole("button", { name: /Launch/ })).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  });
}

test("the staff follow the facility", async ({ page }) => {
  await toRoles(page);
  await choose(page, /Registered Nurse/);
  await expect(page.getByText(/Sarah Jenkins, RN/)).toBeVisible();
  await page.locator("select").selectOption("City General Infirmary");
  await expect(page.getByText(/Amanda Ross, RN/)).toBeVisible();
});

test("the user menu changes role without going back to the gateway", async ({ page }) => {
  await open(page, "/nursing-board");
  await chooseInBar(page, "role", /Corporate Finance/);
  await expect(page).toHaveURL(/finance-board/);
  await expect(page.getByRole("heading", { level: 1, name: /Finance & Accounts/ })).toBeVisible();
});
