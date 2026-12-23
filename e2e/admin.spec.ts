import { expect, test } from "./fixtures";
import { open, railLink } from "./helpers";

const PASSCODE = "1998"; // a stand-in lock, shipped in the browser bundle; see src/hooks/useAdminUnlock.ts

test("/office shows nothing until the passcode is right", async ({ page, backend }) => {
  await open(page, "/office");
  const code = page.getByLabel("Passcode");
  await expect(code).toBeVisible();
  await expect(page.getByText(/Filter agents|SWARM/)).toHaveCount(0);
  await code.fill("0000");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByText(/Incorrect passcode/)).toBeVisible();
  await code.fill(PASSCODE);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByLabel(/Filter agents/)).toBeVisible();
  expect(backend.unknown).toEqual([]);
});

// The page heading names the section too, so each is recognised by something inside it.
const SECTIONS: [link: string, heading: RegExp][] = [
  ["Feature controls", /IT Admin Access Required/],
  ["Users", /User Directory/],
  ["Audit log", /Event Ledger/],
  ["Admin analytics", /Network performance/],
  ["Medical dictionary", /Value Set Library/],
  ["FHIR interoperability", /^FHIR Interoperability/],
];
for (const [link, heading] of SECTIONS) {
  test(`System Admin section "${link}" loads`, async ({ page }) => {
    await open(page, "/system-admin");
    await railLink(page, link).click();
    await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");
  });
}

test("every Medical Dictionary section loads", async ({ page }) => {
  await open(page, "/system-admin?tab=dictionary");
  for (const name of [
    "Value Set Library",
    "Cross-Map Studio",
    "NLP Audit Logs",
    "Safety Alerts",
    "Live Terminology Matrix",
    "Auto Terminologist",
    "Taxonomy Tree",
  ]) {
    await page.getByRole("button", { name }).first().click();
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("This page didn't load")).toHaveCount(0);
  }
});

/* Automation switched off for the whole network. Neither works on main; see the bugs in the pull request. */

// Not on main yet: useAutomationEnabled starting from the same value on the server and in the browser.
test.fixme("a browser that remembers automation is off loads without a hydration error", async ({
  page,
  backend,
}) => {
  backend.tables.system_settings[0].automation_enabled = false;
  await page.addInitScript(() => localStorage.setItem("spehr_automation_enabled", "false"));
  await open(page, "/lab-board");
  await expect(page.getByText("Manual Mode")).toBeVisible();
});

// Not on main yet: the simulation waiting for the automation setting before its first run.
test.fixme("with automation off, a new browser changes no orders", async ({ page, backend }) => {
  backend.tables.system_settings[0].automation_enabled = false;
  for (const o of backend.tables.lab_orders) o.created_at = "2026-12-21T12:00:00.000Z";
  await open(page, "/nursing-board");
  await expect(page.getByText("Manual Mode")).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(backend.writes.filter((w) => w.table === "lab_orders")).toEqual([]);
});
