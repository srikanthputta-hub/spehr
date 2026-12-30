import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { chooseInBar, open } from "./helpers";
import { fillCensus } from "./shots/census";
import { CITY, DIABETIC, HYPOXIC, MEMORIAL, PEOPLE, PENICILLIN, STROKE } from "./mock/data";

const at = (facility: string) => PEOPLE.filter((p) => p.facility === facility);
const search = /Search patients by/;
const census = (page: Page) => page.getByRole("table", { name: "Unit census" });
const rowOf = (page: Page, mrn: string) => census(page).getByRole("row").filter({ hasText: mrn });
const inCensus = (page: Page, mrn: string) => census(page).getByText(mrn);

test("no critical count and no placeholder patient while vital signs load", async ({
  page,
  backend,
}) => {
  const release = backend.hold("patients");
  await open(page, "/nursing-board");
  await expect(page.getByText("Loading vital signs…")).toBeVisible();
  await expect(page.getByText(/Hypoxia|Hypotension|Hypothermia|Initializing|SpO₂ 0/)).toHaveCount(
    0,
  );
  release();
  await expect(inCensus(page, HYPOXIC.mrn)).toBeVisible();
  await expect(page.getByText("Loading vital signs…")).toHaveCount(0);
});

test("the census lists this facility's patients and flags the one critical reading", async ({
  page,
}) => {
  await open(page, "/nursing-board");
  for (const p of at(MEMORIAL)) await expect(inCensus(page, p.mrn)).toBeVisible();
  await expect(census(page).locator("tbody tr")).toHaveCount(at(MEMORIAL).length);
  await expect(census(page).getByRole("row").filter({ hasText: HYPOXIC.mrn })).toContainText(
    "Hypoxia",
  );
  await expect(page.getByText(/^Hypoxia|Hypoxia Alert/)).toHaveCount(1);
});

test("search finds patients by diagnosis", async ({ page }) => {
  await open(page, "/nursing-board");
  await expect(inCensus(page, PENICILLIN.mrn)).toBeVisible();
  const box = page.getByRole("textbox", { name: search });
  await box.fill("pneumonia");
  await expect(census(page).locator("tbody tr")).toHaveCount(1);
  await expect(inCensus(page, PENICILLIN.mrn)).toBeVisible();
  await box.fill("no such diagnosis");
  await expect(page.getByText("No matches")).toBeVisible();
});

test("another facility shows its own census and nobody else's", async ({ page }) => {
  await open(page, "/nursing-board");
  await expect(inCensus(page, PENICILLIN.mrn)).toBeVisible();
  await chooseInBar(page, "facility", new RegExp(CITY));
  for (const p of at(CITY)) await expect(inCensus(page, p.mrn)).toBeVisible();
  await expect(inCensus(page, PENICILLIN.mrn)).toHaveCount(0);
});

test("a limit on resuscitation and every alert are on the board, and nobody is called stable", async ({
  page,
  backend,
}) => {
  const edith = backend.tables.patients.find((p) => p.mrn === STROKE.mrn)!;
  edith.code_status = "DNR/DNI";
  const marcus = backend.tables.patients.find((p) => p.mrn === DIABETIC.mrn)!;
  marcus.code_status = null;
  await open(page, "/nursing-board");
  await expect(rowOf(page, HYPOXIC.mrn)).toContainText("DNR");
  await expect(rowOf(page, STROKE.mrn)).toContainText("DNR/DNI");
  const row = rowOf(page, DIABETIC.mrn);
  await expect(row).toContainText("Code status not recorded");
  await expect(row).not.toContainText("Full Code");
  await expect(row).toContainText("Critical result not acknowledged");
  await expect(rowOf(page, STROKE.mrn)).toContainText("Stroke Alert");
  await expect(page.getByText(/Stable|BP Stage/)).toHaveCount(0);
});

test("the old task list opens the medication worklist", async ({ page }) => {
  await open(page, "/tasks");
  await expect(page).toHaveURL(/\/worklists\?tab=medication/);
  await expect(page.getByRole("button", { name: /^Medication due/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /Task list/ }),
  ).toHaveCount(0);
});

test("alerts that could not be read are named on both boards", async ({ page, problems }) => {
  await page.route(/\/rest\/v1\/value_set_uses/, (route) =>
    route.fulfill({
      status: 500,
      json: { message: "quota" },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  for (const path of ["/nursing-board", "/physician-board"]) {
    await open(page, path);
    await expect(page.getByText(/Could not read: coded diagnosis alerts/)).toBeVisible();
  }
  // The browser reports the refused request itself; nothing else may go wrong.
  expect(problems.filter((p) => !p.includes("value_set_uses"))).toEqual([]);
  problems.length = 0;
});

test("doses are ticked and recorded for one patient at a time", async ({ page, backend }) => {
  fillCensus(backend.tables);
  await open(page, "/worklists?tab=medication");
  const all = (mrn: string) =>
    page.getByRole("checkbox", { name: `Select every dose of ${mrn} that can be given` });
  await all("MRN-600007").check();
  await expect(page.getByRole("button", { name: "Mark given (1)" })).toBeVisible();
  await all("MRN-600010").check();
  await expect(all("MRN-600007")).not.toBeChecked();
  await page.getByRole("button", { name: "Mark given (1)" }).click();
  await expect(page.getByTestId("dose-patient")).toContainText("MRN-600010");
  await expect(page.getByTestId("dose-patient")).toContainText("Latex");
});

test("the shift shows late, given and coming work by patient and hour", async ({
  page,
  backend,
}) => {
  fillCensus(backend.tables);
  await open(page, "/worklists?tab=shift");
  const table = page.getByRole("table", { name: "Shift by hour" });
  await expect(table.getByRole("columnheader", { name: "22:00 now" })).toBeVisible();
  await expect(table.getByRole("row", { name: /MRN-600007/ })).toContainText("17:28 Overdue");
  const tobias = table.getByRole("row", { name: /MRN-100002/ });
  await expect(tobias).toContainText(/21:34\s+Given\s*Lisinopril/);
  await expect(tobias).toContainText(/Collect\s*C-Reactive Protein/);
  await expect(tobias).toContainText(/Held\s*Amoxicillin/);
});
