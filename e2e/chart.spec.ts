import { expect, test, type Page } from "./fixtures";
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

/** Six allergies: more than the header has room for at any width. */
const MANY = [
  "Penicillin (Anaphylaxis)",
  "Sulfamethoxazole-trimethoprim (Stevens-Johnson syndrome)",
  "Codeine (Vomiting)",
  "Latex (Contact dermatitis)",
  "Iodinated contrast (Hives)",
  "Peanuts",
];
const setAllergies = (backend: { tables: Record<string, Record<string, unknown>[]> }) => {
  backend.tables.patients.find((p) => p.mrn === DIABETIC.mrn)!.allergies = MANY.join(", ");
  backend.tables.allergies = [];
};

for (const width of [320, 390, 768, 1024, 1440]) {
  test(`a long allergy list says how many more there are and opens in full at ${width} px`, async ({
    page,
    backend,
  }) => {
    setAllergies(backend);
    await page.setViewportSize({ width, height: 844 });
    await openChart(page, DIABETIC.mrn);
    const banner = page.getByRole("region", { name: "Patient banner" });
    const more = banner.getByRole("button", { name: /^\+\d more: show the full list/ });
    await expect(more).toBeInViewport({ ratio: 1 });
    await expect(
      banner
        .getByText(/Penicillin/)
        .filter({ visible: true })
        .first(),
    ).toBeInViewport();
    await expectNoSidewaysScroll(page);
    // What is written out and what the button counts add up to the whole list.
    const line = more.locator("xpath=..");
    const count = Number((await more.innerText()).match(/\d+/)![0]);
    const written = await line.evaluate(
      (el, all) => all.filter((a) => el.firstElementChild!.textContent!.includes(a)).length,
      MANY,
    );
    expect(written).toBeGreaterThan(0);
    expect(written + count).toBe(MANY.length);

    await more.focus();
    await page.keyboard.press("Enter");
    const list = page.getByRole("dialog", { name: "All allergies" });
    await expect(list.getByRole("listitem")).toHaveCount(MANY.length);
    await expect(list).toContainText("Stevens-Johnson syndrome");
    await expect(list).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(more).toBeFocused();
    await more.click();
    await expect(list).toBeVisible();
  });
}

test("an allergy list that fits has no button, and an unfinished one says so", async ({
  page,
  backend,
}) => {
  const release = backend.hold("allergies");
  await openChart(page, DIABETIC.mrn);
  const banner = page.getByRole("region", { name: "Patient banner" });
  const allergy = banner.getByText(/^Sulfa/).filter({ visible: true });
  await expect(allergy).toHaveText("Sulfa, …");
  release();
  await expect(allergy).toHaveText("Sulfa");
  await expect(banner.getByRole("button")).toHaveCount(0);
});

/** Every read of a table fails until the returned function is called. */
async function failReads(page: Page, table: string) {
  let down = true;
  await page.route(`**/rest/v1/${table}*`, (route) =>
    down
      ? route.fulfill({
          status: 402,
          json: { message: "exceed_egress_quota" },
          headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "*" },
        })
      : route.fallback(),
  );
  return () => {
    down = false;
  };
}
/** The browser itself logs each refused request; nothing else may go wrong. */
function onlyRefused(problems: string[]) {
  expect(problems.splice(0).filter((p) => !p.includes("status of 402"))).toEqual([]);
}

test("charted allergies that could not be read: the header never passes for the whole list", async ({
  page,
  backend,
  problems,
}) => {
  await failReads(page, "allergies");
  setAllergies(backend);
  await page.setViewportSize({ width: 390, height: 844 });
  await openChart(page, DIABETIC.mrn);
  const more = page.getByRole("button", { name: /more, may be incomplete/ });
  // The read is tried four times first.
  await expect(more).toBeInViewport({ ratio: 1, timeout: 15_000 });
  await expectNoSidewaysScroll(page);
  await more.click();
  await expect(page.getByRole("dialog", { name: "All allergies" })).toContainText(
    "could not be read",
  );
  onlyRefused(problems);
});

test("chart lists that cannot be read say why in plain words, and Retry reads them", async ({
  page,
  problems,
}) => {
  const labsUp = await failReads(page, "lab_orders");
  const invoicesUp = await failReads(page, "fhir_invoices");
  await openChart(page, DIABETIC.mrn);
  const labs = page.getByRole("region", { name: "Common Labs" });
  await expect(labs.getByRole("alert")).toContainText(
    "Laboratory results could not be loaded. The database has reached its data limit.",
  );
  const invoices = page.getByRole("region", { name: /Invoices/ });
  await expect(invoices.getByRole("alert")).toContainText("The invoices could not be loaded.");
  await expect(page.getByText(/exceed_egress/)).toHaveCount(0);
  labsUp();
  invoicesUp();
  await labs.getByRole("button", { name: "Retry" }).click();
  await expect(labs).toContainText("Potassium");
  await invoices.getByRole("button", { name: "Retry" }).click();
  await expect(invoices.getByRole("alert")).toHaveCount(0);
  onlyRefused(problems);
});

test("a chart that cannot be opened says why in plain words", async ({ page, problems }) => {
  const up = await failReads(page, "patients");
  await open(page, `/patient/${DIABETIC.mrn}`);
  await expect(page.getByRole("heading", { name: "The chart could not be read" })).toBeVisible();
  await expect(page.getByText("The database has reached its data limit.")).toBeVisible();
  up();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("region", { name: "Patient banner" })).toBeVisible();
  onlyRefused(problems);
});

test("the focused chart search has the standard ring", async ({ page }) => {
  await openChart(page, DIABETIC.mrn);
  const box = page.getByRole("searchbox", { name: "Search this chart" });
  await box.focus();
  const style = await box.locator("xpath=..").evaluate((el) => {
    const s = getComputedStyle(el);
    const ring = document.createElement("i");
    ring.style.color = "var(--ring)";
    document.body.append(ring);
    return {
      width: s.outlineWidth,
      line: s.outlineStyle,
      same: s.outlineColor === getComputedStyle(ring).color,
    };
  });
  expect(style).toEqual({ width: "2px", line: "solid", same: true });
});

test("on paper the synthetic-data note has its own space at the foot of every page", async ({
  page,
}) => {
  await openChart(page, DIABETIC.mrn);
  await page.emulateMedia({ media: "print" });
  const space = page.getByTestId("print-footer-space");
  // A table footer is what the browser repeats on each sheet.
  expect(await space.locator("xpath=..").evaluate((el) => getComputedStyle(el).display)).toBe(
    "table-footer-group",
  );
  expect(await page.evaluate(() => getComputedStyle(document.body).display)).toBe("table");
  const note = page.getByTestId("print-footer");
  await expect(note).toBeVisible();
  expect((await space.boundingBox())!.height).toBeGreaterThan((await note.boundingBox())!.height);
});

test("imaging that is ordered has the same blue status as on the radiology board", async ({
  page,
  backend,
}) => {
  backend.tables.radiology_orders.push({
    id: "rad-ordered",
    patient_mrn: DIABETIC.mrn,
    exam_type: "XR Foot",
    modality: "XR",
    status: "ordered",
    ordered_at: NOW,
    created_at: NOW,
  });
  await openChart(page, DIABETIC.mrn);
  for (const tab of ["Diagnostics", "Other Clinical"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    if (tab === "Diagnostics") {
      const imaging = page.getByRole("button", { name: /Radiology|Imaging/ });
      if (await imaging.count()) await imaging.first().click();
    }
    await expect(page.getByText("Ordered", { exact: true }).first()).toHaveClass(/text-info/);
  }
});
