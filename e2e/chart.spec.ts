import { expect, test } from "./fixtures";
import { chartTool, expectNoSidewaysScroll, open, openChart, switchRole } from "./helpers";
import { NOW } from "./env";
import { DIABETIC, HYPOXIC, PENICILLIN, STROKE } from "./mock/data";

for (const width of [390, 1024, 1440]) {
  test(`the banner says who and what allergy at ${width} px, with no sideways scroll`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openChart(page, PENICILLIN.mrn);
    const banner = page.getByRole("region", { name: "Patient banner" });
    for (const text of [/Tobias Fenwick/, PENICILLIN.mrn, /Penicillin/])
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
    .getByRole("row", { name: STROKE.mrn })
    .getByRole("link", { name: /Open Chart/ })
    .click();
  await expect(page).toHaveURL(new RegExp(STROKE.mrn));
  await expect(page.getByRole("region", { name: "Patient banner" })).toContainText("Edith Marlowe");
});

test("chart search finds a result and a note, and opens the section", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  const box = page.getByRole("searchbox", { name: "Search this chart" });
  await box.fill("insulin");
  await expect(page.getByRole("button", { name: /Progress Note.*insulin/s })).toBeVisible();
  await box.fill("potassium 6.9");
  await page.getByRole("button", { name: /Potassium.*Results/s }).click();
  await expect(page.getByRole("row", { name: /Potassium.*6\.9.*CRITICAL/s })).toBeVisible();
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
  await open(page, "/nursing-board");
  await switchRole(page, /Attending Physician/);
  await expect(page).toHaveURL(/physician-board/);
  await openChart(page, STROKE.mrn);
  await page.getByRole("button", { name: "Provider Notes", exact: true }).click();
  const unsigned = page.getByRole("article").filter({ hasText: "Old note without a signature." });
  await expect(unsigned).toContainText("Author not recorded");
  await expect(unsigned).toContainText("Not signed");

  await page.getByRole("button", { name: "Add Clinical Note" }).click();
  await page.getByPlaceholder(/Document clinical observations/).fill("Swallow screen passed.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await chartTool(page, "Sign 1").click();
  const dialog = page.getByRole("dialog", { name: /Signature/ });
  const signer = (await dialog.getByRole("strong").innerText()).replace(/ \(.*$/, "");
  await dialog.getByLabel("Clinician PIN").fill("1234");
  await dialog.getByRole("button", { name: "Verify & Sign" }).click();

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

test("every chart tab opens and has its own address", async ({ page }) => {
  await openChart(page, HYPOXIC.mrn);
  const tabs = page.getByRole("navigation", { name: "Chart sections" });
  for (const [name, content] of [
    ["Diagnostics", "Laboratory Results"],
    ["Nurse/Allied Health", "Nursing Assessment"],
    ["Medications", "Medication Administration Record"],
    ["History & Problems", "Past Medical History"],
    ["Administrative", "Demographics"],
    ["Other Clinical", "Microbiology"],
    ["Activity", "Encounter Activity Timeline"],
    ["Flowsheets", "Vital Signs Flowsheet"],
    ["Health Mgmt", "Preventive / Screening"],
    ["Summary", "Triage Info"],
  ]) {
    await tabs.getByRole("button", { name, exact: true }).click();
    await expect(page.getByRole("heading", { name: content, exact: true })).toBeVisible();
  }
  await page.goto(`/patient/${HYPOXIC.mrn}#flowsheets`);
  await expect(page.getByTestId("flowsheet")).toBeVisible();
});

test("an order that may not be given stays on the medication record with its reason", async ({
  page,
}) => {
  await openChart(page, PENICILLIN.mrn);
  await page.getByRole("button", { name: "Medications", exact: true }).click();
  const row = page.getByTestId("mar").getByRole("row", { name: /Amoxicillin/i });
  await expect(row).toContainText(/Held|Rejected/);
  await expect(row).toContainText(/Penicillin/);
});
