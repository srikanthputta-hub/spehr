import { expect, test } from "./fixtures";
import { chooseFacility, open } from "./helpers";
import { CITY, DIABETIC, HYPOXIC, MEMORIAL, PEOPLE, PENICILLIN, STROKE } from "./mock/data";

const at = (facility: string) => PEOPLE.filter((p) => p.facility === facility);
const search = /Search patients|Search name/;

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
  await expect(page.getByRole("cell", { name: HYPOXIC.mrn })).toBeVisible();
  await expect(page.getByText("Loading vital signs…")).toHaveCount(0);
});

test("the census lists this facility's patients and flags the one critical reading", async ({
  page,
}) => {
  await open(page, "/nursing-board");
  for (const p of at(MEMORIAL)) await expect(page.getByRole("cell", { name: p.mrn })).toBeVisible();
  await expect(page.getByRole("link", { name: /Open Chart/ })).toHaveCount(at(MEMORIAL).length);
  await expect(page.getByRole("row", { name: HYPOXIC.mrn })).toContainText("Hypoxia");
  await expect(page.getByText(/^Hypoxia|Hypoxia Alert/)).toHaveCount(1);
});

test("search finds patients by diagnosis", async ({ page }) => {
  await open(page, "/nursing-board");
  await expect(page.getByRole("cell", { name: PENICILLIN.mrn })).toBeVisible();
  const box = page.getByRole("textbox", { name: search });
  await box.fill("pneumonia");
  await expect(page.getByRole("link", { name: /Open Chart/ })).toHaveCount(1);
  await expect(page.getByRole("cell", { name: PENICILLIN.mrn })).toBeVisible();
  await box.fill("no such diagnosis");
  await expect(page.getByText("No matches")).toBeVisible();
});

test("another facility shows its own census and nobody else's", async ({ page }) => {
  await open(page, "/nursing-board");
  await expect(page.getByRole("cell", { name: PENICILLIN.mrn })).toBeVisible();
  await chooseFacility(page, CITY);
  for (const p of at(CITY)) await expect(page.getByRole("cell", { name: p.mrn })).toBeVisible();
  await expect(page.getByRole("cell", { name: PENICILLIN.mrn })).toHaveCount(0);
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
  await expect(page.getByRole("row", { name: HYPOXIC.mrn })).toContainText("DNR");
  await expect(page.getByRole("row", { name: STROKE.mrn })).toContainText("DNR/DNI");
  const row = page.getByRole("row", { name: DIABETIC.mrn });
  await expect(row).toContainText("Code status not recorded");
  await expect(row).not.toContainText("Full Code");
  await expect(row).toContainText("Critical result not acknowledged");
  await expect(page.getByRole("row", { name: STROKE.mrn })).toContainText("Stroke Alert");
  await expect(page.getByText(/Stable|BP Stage/)).toHaveCount(0);
});

test("the old task list opens the medication worklist", async ({ page }) => {
  await open(page, "/tasks");
  await expect(page).toHaveURL(/\/worklists\?tab=medication/);
  await expect(page.getByRole("button", { name: "Medication due" })).toHaveAttribute(
    "aria-current",
    "page",
  );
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

test("a phone shows the critical value, its button and why a drug is held without scrolling sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/worklists");
  const row = page.getByRole("row", { name: /Marcus Oyelaran/ });
  for (const item of [
    row.getByText("CRITICAL lab"),
    row.getByText(/6\.9 mmol\/L/),
    row.getByRole("button", { name: /Acknowledge/ }),
  ])
    await expect(item).toBeInViewport({ ratio: 1 });
  await open(page, "/worklists?tab=pharmacy");
  await expect(
    page
      .getByRole("row", { name: /Amoxicillin/ })
      .getByText(/Held/)
      .filter({ visible: true }),
  ).toBeInViewport({ ratio: 1 });
});
