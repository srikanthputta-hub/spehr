import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll, open, railLink } from "./helpers";
import { addAdminData } from "./mock/admin";
import type { Backend } from "./mock/backend";
import { DIABETIC, HYPOXIC } from "./mock/data";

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

/* Site Operations: the site manager's page. */

/** A request to move one of the patients of Memorial Hospital. */
function requestTransfer(backend: Backend, to: string, status = "Pending Approval") {
  const transfer = {
    id: "transfer-1",
    patient_mrn: DIABETIC.mrn,
    patient_name: "Marcus Oyelaran",
    source_facility: "Memorial Hospital",
    destination_facility: to,
    requesting_physician: "Dr. Robert Patel",
    reason_for_transfer: "Closer to the family",
    status,
    created_at: "2026-12-21T20:34:00.000Z",
    approved_by: null,
    failure_reason: null,
  };
  backend.tables.patient_transfers = [transfer];
  return transfer as Record<string, unknown>;
}
/** Answers every request to one table with an error until it is called. */
function breakTable(backend: Backend, table: string) {
  const handle = backend.handle.bind(backend);
  let down = true;
  backend.handle = (req) =>
    down && req.url.includes(`/rest/v1/${table}`)
      ? { ...handle(req), status: 500, body: JSON.stringify({ message: "database is down" }) }
      : handle(req);
  return () => (down = false);
}

test("the house overview adds up the departments and names what waits", async ({
  page,
  backend,
}) => {
  const admitted = backend.tables.patients.filter(
    (p) => p.status === "Admitted" && p.facility_name === "Memorial Hospital",
  );
  await open(page, "/admin-dashboard");
  const departments = page.getByRole("region", { name: "Departments", exact: true });
  await expect(departments.getByRole("row", { name: /^All departments/ })).toContainText(
    String(admitted.length),
  );
  await expect(page.getByText("No transfer waits for approval.")).toBeVisible();
  const waiting = page.getByRole("region", { name: "Waiting work" });
  await expect(waiting.getByRole("row", { name: /^Pharmacy, to verify \d/ })).toBeVisible();
  await waiting.getByRole("link", { name: "Radiology, to read" }).click();
  await expect(page).toHaveURL(/radiology-board/);
});

test("a transfer inside the network moves the record, and a denied one does not", async ({
  page,
  backend,
}) => {
  const patient = backend.tables.patients.find((p) => p.mrn === DIABETIC.mrn)!;
  const transfer = requestTransfer(backend, "City General Infirmary");
  await open(page, "/admin-dashboard");
  const item = page.getByRole("listitem", { name: "Transfer of Marcus Oyelaran" });
  await expect(item).toContainText("To City General Infirmary");
  await item.getByRole("button", { name: "Deny" }).click();
  await expect(item).toHaveCount(0);
  expect(transfer.status).toBe("Denied");
  expect(patient.facility_name).toBe("Memorial Hospital");

  Object.assign(transfer, { status: "Pending Approval" });
  await open(page, "/admin-dashboard");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(item).toHaveCount(0);
  expect(transfer.status).toBe("Completed");
  expect(transfer.approved_by).toBeTruthy();
  expect(patient.facility_name).toBe("City General Infirmary");
});

test("a transfer out of the network warns of the deletion, and a failed one can be retried", async ({
  page,
  backend,
}) => {
  const transfer = requestTransfer(backend, "City Burn Center");
  await open(page, "/admin-dashboard");
  const item = page.getByRole("listitem", { name: "Transfer of Marcus Oyelaran" });
  await expect(item).toContainText("deletes the patient record here for good");
  // The worker of the mock answers without a confirmation.
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(item).toContainText("Transfer not finished");
  expect(transfer.status).toBe("Failed");
  await expect(item.getByRole("button", { name: "Retry deletion" })).toBeEnabled();
});

test("patients and transfers that cannot be read are errors, not an empty house", async ({
  page,
  backend,
  problems,
}) => {
  const repair = [breakTable(backend, "patients"), breakTable(backend, "patient_transfers")];
  await open(page, "/admin-dashboard");
  await expect(page.getByText(/The patients could not be read: database is down/)).toBeVisible();
  await expect(page.getByText(/The transfers could not be read: database is down/)).toBeVisible();
  await expect(page.getByText(/No patient is admitted|No transfer waits/)).toHaveCount(0);
  repair.forEach((r) => r());
  await page.getByRole("button", { name: "Retry" }).first().click();
  await expect(page.getByRole("row", { name: /^All departments/ })).toBeVisible();
  const own = problems.splice(0);
  expect(own.filter((p) => !p.includes("status of 500"))).toEqual([]);
});

test("the census log opens the summary of a stay, which does not hide a part it could not read", async ({
  page,
  backend,
  problems,
}) => {
  await open(page, "/admin-dashboard");
  await page.getByRole("button", { name: "Census log" }).click();
  await expect(page).toHaveURL(/view=census/);
  const row = page
    .getByRole("table", { name: "Census log" })
    .getByRole("row", { name: new RegExp(HYPOXIC.mrn) });
  await expect(row).toContainText("Still admitted");
  const repair = breakTable(backend, "allergies");
  await row.getByRole("button", { name: /^Open the summary/ }).click();
  const dialog = page.getByRole("dialog", { name: /^Draft summary/ });
  await expect(dialog.getByRole("alert")).toContainText("Could not be read: allergies");
  await expect(dialog.getByRole("button", { name: "Print draft" })).toBeDisabled();
  repair();
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect(dialog).toContainText("Not a discharge document");
  await expect(dialog).toContainText("Not reviewed by a clinician");
  const own = problems.splice(0);
  expect(own.filter((p) => !p.includes("status of 500"))).toEqual([]);
});

test("the site manager's page fits a phone", async ({ page, backend }) => {
  requestTransfer(backend, "City Burn Center");
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/admin-dashboard");
  await expect(page.getByRole("row", { name: /^All departments/ })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await open(page, "/admin-dashboard?view=census");
  await expect(page.getByRole("table", { name: "Census log" })).toBeVisible();
  await expectNoSidewaysScroll(page);
});
