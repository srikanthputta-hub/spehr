import { expect, test, type Page } from "./fixtures";
import { open } from "./helpers";
import { DIABETIC } from "./mock/data";

async function openBooking(page: Page) {
  await open(page, "/admissions-board");
  await page
    .getByRole("button", { name: /Scheduling/ })
    .first()
    .click();
  await page.getByRole("button", { name: /Book Appointment/ }).click();
  return page.getByRole("dialog", { name: /Book Appointment/ });
}

test("a new appointment starts at the next quarter hour and ends 30 minutes later", async ({
  page,
  backend,
}) => {
  const dialog = await openBooking(page);
  // The browser clock starts at 17:34 in New York.
  await expect(dialog.getByLabel("Start", { exact: true })).toHaveValue("2026-12-21T17:45");
  await expect(dialog.getByText(/Ends .*18:15/)).toBeVisible();

  await dialog.getByLabel(/Find patient/).fill("oyelaran");
  await dialog.getByRole("button", { name: new RegExp(DIABETIC.mrn) }).click();
  await expect(dialog.getByLabel(/Patient Name/)).toHaveValue("Marcus Oyelaran");
  await dialog.getByRole("button", { name: /Book Appointment/ }).click();
  await expect(dialog).toHaveCount(0);
  const [booked] = backend.writes.find((w) => w.table === "fhir_appointments")!.rows;
  expect(booked.patient_mrn).toBe(DIABETIC.mrn);
  expect(Date.parse(String(booked.end_time)) - Date.parse(String(booked.start_time))).toBe(
    30 * 60_000,
  );
});
