import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { open, railLink } from "./helpers";
import { addAdminData } from "./mock/admin";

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

// Each section is known by its own heading and by something only it shows.
const SECTIONS: [link: string, heading: RegExp, inside: (page: Page) => Locator][] = [
  [
    "Feature controls",
    /^Command Center$/,
    (page) => page.getByRole("heading", { name: "IT Admin Access Required" }),
  ],
  ["Users", /^Users$/, (page) => page.getByRole("table", { name: "Staff directory" })],
  ["Audit log", /^Audit log$/, (page) => page.getByRole("table", { name: "Audit log" })],
  [
    "Admin analytics",
    /^Network Analytics$/,
    (page) => page.getByRole("heading", { name: /Network performance/ }).first(),
  ],
  [
    "Medical dictionary",
    /^Medical Dictionary$/,
    (page) => page.getByRole("table", { name: "Value sets" }),
  ],
  [
    "FHIR interoperability",
    /^FHIR Interoperability$/,
    (page) => page.getByRole("table", { name: "Admissions as FHIR records" }),
  ],
];
for (const [link, heading, inside] of SECTIONS) {
  test(`System Admin section "${link}" loads`, async ({ page }) => {
    await open(page, "/system-admin");
    await railLink(page, link).click();
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(inside(page)).toBeVisible();
    await page.waitForLoadState("networkidle");
  });
}

test("the network settings stay locked until the passcode, then switch and save", async ({
  page,
  backend,
}) => {
  addAdminData(backend.tables);
  await open(page, "/system-admin");
  await expect(page.getByRole("switch")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Discharge all patients" })).toHaveCount(0);
  await page.getByLabel("Passcode").fill(PASSCODE);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("switch", { name: /^Automation for the whole/ })).toBeChecked();
  const nurse = page.getByRole("switch", { name: "Vitals entry for Registered nurse" });
  await expect(nurse).toBeChecked();
  await nurse.click();
  await expect
    .poll(() => backend.writes.filter((w) => w.table === "role_permissions"))
    .toHaveLength(1);
  await expect(nurse).not.toBeChecked();
});

test("a member of staff is changed beside the list", async ({ page, backend }) => {
  addAdminData(backend.tables);
  await open(page, "/system-admin?tab=users");
  const table = page.getByRole("table", { name: "Staff directory" });
  const row = table.locator("tbody tr").first();
  await row.click();
  const pane = page.getByRole("region", { name: /^Access of/ });
  await expect(pane.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await pane.getByRole("switch", { name: "Account active" }).click();
  await pane.getByRole("button", { name: "Save changes" }).click();
  await expect(row.getByText("Suspended")).toBeVisible();
  expect(backend.writes.filter((w) => w.table === "hospital_staff")).toHaveLength(1);
});

test("the audit log says which records it could not read", async ({ page, backend, problems }) => {
  backend.fail("medication_orders");
  await open(page, "/system-admin?tab=audit");
  await expect(page.getByRole("alert")).toContainText("medication orders");
  await expect(
    page
      .getByRole("table", { name: "Audit log" })
      .getByText(/Lab ordered/)
      .first(),
  ).toBeVisible();
  // The browser itself reports the failed requests.
  expect(problems.every((p) => /status of 500/.test(p))).toBe(true);
  problems.length = 0;
});

test("a person reads the codes of an admission and approves them", async ({ page, backend }) => {
  addAdminData(backend.tables);
  await open(page, "/system-admin?tab=dictionary");
  await page.getByRole("button", { name: "NLP Audit Logs" }).first().click();
  const table = page.getByRole("table", { name: "Coding to review" });
  await table.locator("tbody tr").last().click();
  const pane = page.getByRole("region", { name: /^Coding of/ });
  await expect(pane.getByRole("heading", { name: "Medications" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Re-code" })).toBeEnabled();
  await pane.getByRole("button", { name: "Approve" }).click();
  await expect
    .poll(() => backend.writes.filter((w) => w.table === "nlp_audit_logs").length)
    .toBeGreaterThan(0);
});

test("a coding audit that cannot be read is not shown as empty", async ({
  page,
  backend,
  problems,
}) => {
  backend.fail("nlp_audit_logs");
  await open(page, "/system-admin?tab=dictionary");
  await page.getByRole("button", { name: "NLP Audit Logs" }).first().click();
  await expect(page.getByRole("alert")).toContainText("Could not read the coding audit");
  await expect(page.getByText(/No coding waits/)).toHaveCount(0);
  expect(problems.every((p) => /status of 500/.test(p))).toBe(true);
  problems.length = 0;
});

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
