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

/* Automation: nothing may run on a setting that has not been read. */

test("a browser that remembers automation is off loads without a hydration error", async ({
  page,
  backend,
}) => {
  backend.tables.system_settings[0].automation_enabled = false;
  await page.addInitScript(() => localStorage.setItem("spehr_automation_enabled", "false"));
  await open(page, "/lab-board");
  await expect(page.getByText("Automation off")).toBeVisible();
});

test("with automation off, a new browser changes no orders", async ({ page, backend }) => {
  backend.tables.system_settings[0].automation_enabled = false;
  for (const o of backend.tables.lab_orders) o.created_at = "2026-12-21T12:00:00.000Z";
  await open(page, "/nursing-board");
  await expect(page.getByText("Automation off")).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(backend.writes.filter((w) => w.table === "lab_orders")).toEqual([]);
});

test("the simulation waits until the automation setting is read, then runs when it is on", async ({
  page,
  backend,
}) => {
  for (const o of backend.tables.lab_orders) o.created_at = "2026-12-21T12:00:00.000Z";
  // A remembered "on" may be out of date, so it must not start anything either.
  await page.addInitScript(() => localStorage.setItem("spehr_automation_enabled", "true"));
  const release = backend.hold("system_settings");
  const labWrites = () => backend.writes.filter((w) => w.table === "lab_orders").length;
  await open(page, "/nursing-board");
  await expect(
    page.getByRole("table", { name: "Unit census" }).getByText(/MRN-/).first(),
  ).toBeVisible();
  await expect(page.getByText("Checking automation")).toBeVisible();
  expect(labWrites()).toBe(0);
  release();
  await expect(page.getByText("Checking automation")).toBeHidden();
  await expect(page.getByText("Automation off")).toBeHidden();
  await expect.poll(labWrites).toBeGreaterThan(0);
});

test("Site Operations loads when the browser's clock is not the server's", async ({ page }) => {
  // The next 12-hour shift, so both the hours and the relief names differ from the server's.
  await page.clock.setSystemTime("2026-12-22T03:10:00.000Z");
  await open(page, "/admin-dashboard");
  await expect(page.getByTitle("Hours worked this shift").first()).toHaveText(/3\.2|3h/);
});
