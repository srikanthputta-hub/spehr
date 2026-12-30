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
  [/System Administration/, "/system-admin", /Command Center/],
];

test("the login screen offers nine roles and waits for a choice", async ({ page }) => {
  await open(page, "/");
  await expect(page.getByRole("radio")).toHaveCount(ROLES.length);
  await expect(page.getByRole("button", { name: "Log in" })).toBeDisabled();
  await expect(page.getByLabel(/password/i)).toHaveCount(0);
});

for (const [label, path, heading] of ROLES) {
  test(`${path} is where its role lands`, async ({ page }) => {
    await open(page, "/");
    await page.getByRole("radio", { name: label }).check();
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page).toHaveURL(new RegExp(`${path}(\\?|$)`));
    await expect(page.getByRole("button", { name: "Log in" })).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  });
}

test("the last role is ready to log in again, and the staff follow the facility", async ({
  page,
}) => {
  await open(page, "/pharmacy-queue");
  await chooseInBar(page, "role", /Laboratory Technician/);
  await expect(page).toHaveURL(/lab-board/);
  await open(page, "/");
  await expect(page.getByRole("radio", { name: /Laboratory Technician/ })).toBeChecked();
  const nurse = page.getByRole("row", { name: /Registered Nurse/ });
  await expect(nurse).toContainText("Sarah Jenkins, RN");
  await page.getByLabel("Facility").selectOption("City General Infirmary");
  await expect(nurse).toContainText("Amanda Ross, RN");
});

test("the user menu changes role without going back to the gateway", async ({ page }) => {
  await open(page, "/nursing-board");
  await chooseInBar(page, "role", /Corporate Finance/);
  await expect(page).toHaveURL(/finance-board/);
  await expect(page.getByRole("heading", { level: 1, name: /Finance & Accounts/ })).toBeVisible();
});
