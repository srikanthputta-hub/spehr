import { expect, test } from "./fixtures";
import { chartTool, chooseInBar, expectNoSidewaysScroll, open, openChart } from "./helpers";
import { NOW } from "./env";
import { DIABETIC, HYPOXIC, PENICILLIN, STROKE } from "./mock/data";

for (const width of [390, 1024, 1440]) {
  test(`the banner says who and what allergy at ${width} px, with no sideways scroll`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openChart(page, PENICILLIN.mrn);
    const banner = page.getByRole("region", { name: "Patient banner" });
    for (const text of [/Fenwick, Tobias/, PENICILLIN.mrn, /Penicillin/])
      await expect(banner.getByText(text).filter({ visible: true }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expectNoSidewaysScroll(page);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(banner).toBeInViewport();
  });
}

test("a chart opens from the census", async ({ page }) => {
  await open(page, "/nursing-board");
  await page
    .getByRole("table", { name: "Unit census" })
    .getByRole("link", { name: "Marlowe, Edith" })
    .click();
  await expect(page).toHaveURL(new RegExp(STROKE.mrn));
  await expect(page.getByRole("region", { name: "Patient banner" })).toContainText(
    "Marlowe, Edith",
  );
});

test("chart search finds a result and a note, and opens the section", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  const box = page.getByRole("searchbox", { name: "Search this chart" });
  await box.fill("insulin");
  await expect(page.getByRole("button", { name: /Progress Note.*insulin/s })).toBeVisible();
  await box.fill("potassium 6.9");
  await page.getByRole("button", { name: /Potassium.*Results/s }).click();
  await expect(page.getByRole("row", { name: /Potassium.*6\.9.*critical/s })).toBeVisible();
  await box.fill("zzzz");
  await expect(page.getByText(/No matches for/)).toBeVisible();
});

test("the discharge summary starts empty, and every check and a reason are needed", async ({
  page,
}) => {
  await openChart(page, HYPOXIC.mrn);
  await chartTool(page, "Discharge").click();
  const dialog = page.getByRole("dialog", { name: /Discharge patient/i });
  await expect(dialog.getByLabel(/Discharge summary/)).toHaveValue("");
  const confirm = dialog.getByRole("button", { name: "Discharge", exact: true });
  await dialog.getByLabel(/Reason for discharge/).fill("Goals met");
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/Follow-up: with whom/).fill("Dr. Patel in one week");
  const checks = dialog.getByRole("checkbox");
  await expect(checks).toHaveCount(4);
  for (const check of await checks.all()) {
    await expect(confirm).toBeDisabled();
    await check.click();
    await expect(check).toBeChecked();
  }
  await expect(confirm).toBeEnabled();
});

test("a critical result nobody has acknowledged blocks the discharge", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  await chartTool(page, "Discharge").click();
  const dialog = page.getByRole("dialog", { name: /Discharge patient/i });
  await expect(dialog.getByRole("alert")).toContainText(/blocked.*Potassium/);
});

test("a note is signed by the person signed in, with role and time; one without a signature says so", async ({
  page,
  backend,
}) => {
  backend.tables.provider_notes.push({
    id: "unsigned",
    patient_mrn: STROKE.mrn,
    note_type: "Nursing Shift Note",
    content: "Old note without a signature.",
    author_name: null,
    author_role: null,
    signed_at: null,
    created_at: NOW,
  });
  await openChart(page, STROKE.mrn);
  await chooseInBar(page, "role", /Attending Physician/);
  await openChart(page, STROKE.mrn);
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await page.getByRole("button", { name: /Nursing Shift Note/ }).click();
  const unsigned = page.getByRole("article").filter({ hasText: "Old note without a signature." });
  await expect(unsigned).toContainText("Author not recorded");
  await expect(unsigned).toContainText("Not signed");

  await page.getByRole("button", { name: "New note" }).click();
  await page.getByPlaceholder(/Document clinical observations/).fill("Swallow screen passed.");
  await page.getByRole("button", { name: "Save draft" }).click();
  await chartTool(page, "Sign (1)").click();
  const dialog = page.getByRole("dialog", { name: /signature/ });
  const signer = (await dialog.getByRole("strong").innerText()).replace(/ \(.*$/, "");
  await dialog.getByLabel("Clinician PIN").fill("1234");
  await dialog.getByRole("button", { name: "Sign", exact: true }).click();

  const note = page.getByRole("article").filter({ hasText: "Swallow screen passed." });
  await expect(note).toContainText(signer);
  await expect(note).toContainText("Attending Physician");
  await expect(note).toContainText(/Signed \d+ \w+ 2026/);
  const [saved] = backend.writes.filter((w) => w.table === "provider_notes");
  expect(saved.rows[0]).toMatchObject({
    author_name: signer,
    author_role: "Attending Physician",
  });
  expect(signer).not.toBe("");
  expect(signer).not.toContain("Sarah Jenkins");
  expect(Date.parse(String(saved.rows[0].signed_at))).toBeGreaterThanOrEqual(Date.parse(NOW));
});

test("a test opens its trend and a value its report", async ({ page }) => {
  await open(page, `/patient/${DIABETIC.mrn}#laboratory`);
  const row = page.getByRole("row", { name: /Potassium/ });
  await row.getByRole("button", { name: "Potassium" }).click();
  const pane = page.getByRole("region", { name: "Potassium: trend" });
  await expect(pane).toContainText(/6\.9/);
  await pane.getByRole("button", { name: "Close trend" }).click();
  await expect(pane).toHaveCount(0);
  await row.getByRole("button", { name: /6\.9/ }).click();
  await expect(pane.locator("[aria-current]")).toContainText(/6\.9.*CRITICAL.*Ordered by/s);
  // One group at a time: the chosen one replaces the others.
  const groups = page.getByRole("navigation", { name: "Result groups" });
  await groups.getByRole("button", { name: /Vital signs/ }).click();
  await expect(page.getByRole("table", { name: "Vital signs" })).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("the medicines grid is filtered, and a held order says why in every filter it belongs to", async ({
  page,
}) => {
  await open(page, `/patient/${PENICILLIN.mrn}#mar`);
  const show = page.getByRole("group", { name: "Show orders" });
  const held = page.getByTestId("mar-row").and(page.locator('[data-state="held"]'));
  await expect(held).toContainText(/Amoxicillin.*Penicillin/s);
  await expect(page.getByTestId("mar-grid")).toContainText(/Now \d\d:\d\d/);
  await show.getByRole("button", { name: /^Scheduled/ }).click();
  await expect(held).toHaveCount(1);
  await show.getByRole("button", { name: /^As needed/ }).click();
  await expect(held).toHaveCount(0);
});

test("the summary switches between reports", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  const reports = page.getByRole("group", { name: "Summary report" });
  await expect(page.getByRole("region", { name: "Tasks due" })).toBeVisible();
  await reports.getByRole("button", { name: "Laboratory" }).click();
  await expect(page.getByRole("table", { name: "Laboratory results" })).toBeVisible();
  await reports.getByRole("button", { name: "Medicines" }).click();
  await expect(
    page.getByRole("region", { name: "Medication administration record" }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Tasks due" })).toHaveCount(0);
});

const TABS = [
  "results",
  "imaging",
  "vitals",
  "mar",
  "orders",
  "notes",
  "history",
  "administrative",
];
for (const width of [390, 1024])
  test(`no tab scrolls the page sideways at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openChart(page, PENICILLIN.mrn);
    for (const tab of TABS) {
      await page.evaluate((t) => (window.location.hash = t), tab);
      await page.waitForLoadState("networkidle");
      await expectNoSidewaysScroll(page);
    }
  });

test("invoices that cannot be read are not shown as none", async ({ page, problems }) => {
  await page.route(/rest\/v1\/fhir_invoices/, (route) =>
    route.fulfill({
      status: 500,
      headers: { "access-control-allow-origin": "*" },
      json: { message: "down" },
    }),
  );
  await open(page, `/patient/${PENICILLIN.mrn}#invoices`);
  await expect(page.getByText("Invoices could not be read.")).toBeVisible();
  await expect(page.getByText(/No invoices/)).toHaveCount(0);
  // The browser logs the refused request; nothing else may be logged.
  expect(problems.filter((p) => !p.includes("fhir_invoices"))).toEqual([]);
  problems.length = 0;
});

test("the 12-hour vital signs mark what is out of range, as the patient column does", async ({
  page,
}) => {
  await openChart(page, PENICILLIN.mrn);
  const row = (name: string) =>
    page.getByTestId("vital-trends").getByRole("row", { name: new RegExp(`^${name}`) });
  await expect(row("Temp")).toContainText("101.3 H");
  await expect(row("SpO₂")).toContainText("93 L");
  await expect(row("Pulse")).not.toContainText(/\b[HL]\b/);
});
