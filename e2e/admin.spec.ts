import { expect, test } from "./fixtures";
import AxeBuilder from "@axe-core/playwright";
import { expectNoSidewaysScroll, open, pageTab } from "./helpers";
import { DATA_LIMIT, expectOnlyFailedReads, failReads } from "./failed-reads";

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
const SECTIONS: [tab: string, heading: RegExp][] = [
  ["Feature Controls", /IT Admin Access Required/],
  ["Users", /User Directory/],
  ["Audit Log", /Event Ledger/],
  ["Network Analytics", /Network performance/],
  ["Medical Dictionary", /Value Set Library/],
  ["FHIR Interoperability", /^FHIR Interoperability/],
];
for (const [tab, heading] of SECTIONS) {
  test(`System Admin section "${tab}" loads`, async ({ page }) => {
    await open(page, "/system-admin");
    await pageTab(page, tab).click();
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
  await expect(page.getByText("Manual Mode")).toBeVisible();
});

test("with automation off, a new browser changes no orders", async ({ page, backend }) => {
  backend.tables.system_settings[0].automation_enabled = false;
  for (const o of backend.tables.lab_orders) o.created_at = "2026-12-21T12:00:00.000Z";
  await open(page, "/nursing-board");
  await expect(page.getByText("Manual Mode")).toBeVisible();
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
  await expect(page.getByRole("cell", { name: /^MRN-/ }).first()).toBeVisible();
  await expect(page.getByText("Checking mode")).toBeVisible();
  expect(labWrites()).toBe(0);
  release();
  await expect(page.getByText("AI Engines")).toBeVisible();
  await expect.poll(labWrites).toBeGreaterThan(0);
});

test("Site Operations loads when the browser's clock is not the server's", async ({ page }) => {
  // The next 12-hour shift, so both the hours and the relief names differ from the server's.
  await page.clock.setSystemTime("2026-12-22T03:10:00.000Z");
  await open(page, "/admin-dashboard");
  await expect(page.getByTitle("Hours worked this shift").first()).toHaveText(/3\.2|3h/);
});

/* A read that failed: said where the data would be, never as zero or as an empty list. */

test("Site Manager shows no zeros and no empty transfer list after a failed read", async ({
  page,
  backend,
  problems,
}) => {
  const up = failReads(backend, "patients", "patient_transfers");
  await open(page, "/admin-dashboard");
  const main = page.getByRole("main");
  const patients = main.getByRole("alert").filter({ hasText: "The patients could not be loaded." });
  const transfers = main.getByRole("alert").filter({ hasText: "The transfer requests could not" });
  await expect(patients).toContainText(DATA_LIMIT);
  await expect(transfers).toContainText(DATA_LIMIT);
  // Census, the three encounter tiles and the transfer count.
  expect(await main.getByText("could not be read", { exact: true }).count()).toBeGreaterThan(4);
  await expect(main.getByText(/No pending inter-facility transfer/)).toHaveCount(0);
  await expect(main.getByText(/\b0 of 0 patients/)).toHaveCount(0);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  up();
  await patients.getByRole("button", { name: "Retry" }).click();
  await transfers.getByRole("button", { name: "Retry" }).click();
  await main
    .getByRole("alert")
    .filter({ hasText: "The census could not be loaded." })
    .getByRole("button", { name: "Retry" })
    .click();
  await expect(patients).toHaveCount(0);
  await expect(main.getByText(/No pending inter-facility transfer/)).toBeVisible();
  await expect(main.getByText("could not be read", { exact: true })).toHaveCount(0);
  expectOnlyFailedReads(problems);
});

test("the pharmacy count comes back with Retry", async ({ page, backend, problems }) => {
  const up = failReads(backend, "medication_orders");
  await open(page, "/admin-dashboard");
  const error = page.getByRole("alert").filter({ hasText: "The pharmacy count could not be" });
  await expect(error).toContainText(DATA_LIMIT);
  const unknown = page.getByRole("main").getByText("could not be read", { exact: true });
  await expect(unknown).toHaveCount(1);
  up();
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(error).toHaveCount(0);
  await expect(unknown).toHaveCount(0);
  expectOnlyFailedReads(problems);
});

test("the high-acuity tile is as tall as its neighbours, and unknown after a failed read", async ({
  page,
  backend,
  problems,
}) => {
  const set = backend.tables.custom_value_sets[0];
  backend.tables.custom_value_sets.push({
    ...set,
    id: "set-high-acuity",
    name: "High Acuity ED Presentations",
  });
  const handle = backend.handle.bind(backend);
  // The names of the sets are read, the codes of this one are not.
  backend.handle = (req) =>
    req.url.includes("custom_value_sets") && /name=eq\.High/.test(req.url)
      ? { ...handle(req), status: 402, body: JSON.stringify({ message: "exceed_egress_quota" }) }
      : handle(req);
  await open(page, "/admin-dashboard");
  const tile = page.getByRole("button", { name: /patients — open list/ });
  await expect(tile).toContainText("could not be read");
  await expect(tile).not.toContainText("0");
  const height = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())!.height;
  const census = page.getByText("Total Active Census").locator("..");
  expect(Math.abs((await height(tile)) - (await height(census)))).toBeLessThan(2);
  expect(await height(tile)).toBeLessThan(90);
  await tile.click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("could not be loaded");
  await expect(page.getByRole("dialog")).not.toContainText(/^No /);
  expectOnlyFailedReads(problems);
});

const FAILED_SECTIONS: [name: string, path: string, table: string, what: string, not: RegExp][] = [
  [
    "Value sets",
    "/system-admin?tab=dictionary",
    "custom_value_sets",
    "The value sets",
    /No value set is/,
  ],
  [
    "Safety Alerts",
    "/system-admin?tab=dictionary&subtab=safety",
    "clinical_safety_alerts",
    "The safety alerts",
    /queue clear/,
  ],
  [
    "Matrix",
    "/system-admin?tab=dictionary&subtab=matrix",
    "patients",
    "The matrix",
    /No admissions to display/,
  ],
  [
    "Taxonomy",
    "/system-admin?tab=dictionary&subtab=taxonomy",
    "medical_terminology",
    "The dictionary",
    /No active concepts/,
  ],
  [
    "NLP audits",
    "/system-admin?tab=dictionary&subtab=audits",
    "nlp_audit_logs",
    "The coding audit",
    /No pending items|No approvals yet/,
  ],
  [
    "Staff directory",
    "/system-admin?tab=users",
    "hospital_staff",
    "The staff directory",
    /No staff on record/,
  ],
  ["Audit log", "/system-admin?tab=audit", "patients", "Part of the audit log", /No system events/],
  [
    "FHIR encounters",
    "/system-admin?tab=fhir_interop",
    "patients",
    "The encounters",
    /No encounters to display/,
  ],
  ["Census log", "/admin-dashboard", "patients", "The census", /No patient records for/],
];
for (const [name, path, table, what, not] of FAILED_SECTIONS)
  test(`${name}: a failed read is an error with Retry, in plain words`, async ({
    page,
    backend,
    problems,
  }) => {
    const up = failReads(backend, table);
    await open(page, path);
    const error = page.getByRole("alert").filter({ hasText: `${what} could not be loaded.` });
    await expect(error).toContainText(DATA_LIMIT);
    await expect(page.getByText(not)).toHaveCount(0);
    await expect(page.getByText(/exceed_egress_quota/)).toHaveCount(0);
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    up();
    await error.getByRole("button", { name: "Retry" }).click();
    await expect(error).toHaveCount(0);
    expectOnlyFailedReads(problems);
  });

test("safety alerts already on the screen stay, undecided, when they cannot be read again", async ({
  page,
  backend,
  problems,
}) => {
  await open(page, "/system-admin?tab=dictionary&subtab=safety");
  await expect(page.getByRole("button", { name: "Override" })).toBeVisible();
  failReads(backend, "clinical_safety_alerts");
  await page.getByRole("button", { name: "Refresh" }).first().click();
  await expect(page.getByText(/What is shown may be out of date/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Override" })).toBeVisible();
  // Past the 45 seconds after which the simulation decides.
  await page.clock.runFor(2 * 3600_000);
  const decided = backend.writes.filter(
    (w) => w.table === "clinical_safety_alerts" && w.method === "PATCH",
  );
  expect(decided).toEqual([]);
  expectOnlyFailedReads(problems);
});

test("the value set panel fits a phone, and the dictionary tabs are 40 px high", async ({
  page,
  backend,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  Object.assign(backend.tables.custom_value_sets[0], {
    name: "Penicillin Class Drugs and Every Other Beta-Lactam Antibiotic On File",
  });
  await open(page, "/system-admin?tab=dictionary");
  const section = page.getByRole("button", { name: "Cross-Map Studio" });
  expect((await section.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  await page
    .getByText(/Every Other Beta-Lactam/)
    .first()
    .click();
  const panel = page.getByRole("dialog");
  await expect(panel).toBeVisible();
  const boxes: { x: number; width: number; height: number }[] = [];
  for (const t of await panel.getByRole("tab").all()) boxes.push((await t.boundingBox())!);
  expect(boxes).toHaveLength(5);
  boxes.forEach((b, i) => {
    expect(b.height).toBeGreaterThanOrEqual(40);
    if (i) expect(b.x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width - 1);
  });
  const close = (await panel.getByRole("button", { name: "Close" }).boundingBox())!;
  for (const el of await panel.locator("h2 > *").all()) {
    const b = (await el.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(close.x);
  }
  // The last tab can be reached.
  await panel.getByRole("tab", { name: "FHIR Preview" }).click();
  await expect(panel.getByRole("tab", { name: "FHIR Preview" })).toBeInViewport({ ratio: 1 });
  await expectNoSidewaysScroll(page);
});

test("the two vocabularies of the Cross-Map Studio have names", async ({ page }) => {
  await open(page, "/system-admin?tab=dictionary&subtab=crossmap");
  await expect(page.getByRole("combobox", { name: "Source Vocabulary" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Target Vocabulary" })).toBeVisible();
});

test("the labels of the safety alert tiles have enough contrast", async ({ page }) => {
  await open(page, "/system-admin?tab=dictionary&subtab=safety");
  await expect(page.getByText("Pending review", { exact: true })).toBeVisible();
  const { violations } = await new AxeBuilder({ page })
    .include("[data-testid=safety-tiles]")
    .withRules("color-contrast")
    .analyze();
  expect(violations).toEqual([]);
});

test("a dictionary code is not removed when nobody could check whether it is in use", async ({
  page,
  backend,
  problems,
}) => {
  const code = "R99.9";
  backend.tables.medical_terminology.push({
    ...backend.tables.medical_terminology[0],
    id: "term-unused",
    code_system: "ICD-10",
    code,
    display: "Unused entry",
    category: "Test entries",
  });
  const removed = () =>
    backend.writes.filter((w) => w.table === "medical_terminology" && w.method === "DELETE").length;
  page.on("dialog", (d) => void d.accept());
  const recover = failReads(backend, "conditions");
  await open(page, "/system-admin?tab=dictionary&subtab=taxonomy");
  await page.getByRole("switch", { name: "Last 48h only" }).uncheck();
  const remove = page.getByRole("button", { name: `Remove ${code}` });
  await remove.click();
  await expect(page.getByText("Could not verify usage — delete blocked")).toBeVisible();
  expect(removed()).toBe(0);
  recover();
  await remove.click();
  await expect(page.getByText("Entry removed")).toBeVisible();
  expect(removed()).toBe(1);
  expectOnlyFailedReads(problems);
});
