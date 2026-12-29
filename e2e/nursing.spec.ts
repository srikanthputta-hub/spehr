import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { chooseInBar, open } from "./helpers";
import { CITY, HYPOXIC, MEMORIAL, PEOPLE, PENICILLIN } from "./mock/data";

const at = (facility: string) => PEOPLE.filter((p) => p.facility === facility);
const search = /Search patients by/;
const census = (page: Page) => page.getByRole("table", { name: "Unit census" });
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
