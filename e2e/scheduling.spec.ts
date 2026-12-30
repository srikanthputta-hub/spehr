import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll, open, openBooking } from "./helpers";
import type { Backend } from "./mock/backend";
import { DIABETIC, HYPOXIC } from "./mock/data";

/** Puts the first appointment of the mock on the day of the test clock, 21 December in UTC. */
function visitToday(backend: Backend) {
  const visit = backend.tables.fhir_appointments.find((a) => a.id === "today")!;
  visit.start_time = "2026-12-21T15:00:00.000Z";
  visit.end_time = "2026-12-21T15:45:00.000Z";
  return visit;
}
const pane = (page: Page) => page.getByRole("region", { name: /^Appointment of/ });

test("a new appointment starts at the next quarter hour in UTC and ends 30 minutes later", async ({
  page,
  backend,
}) => {
  const dialog = await openBooking(page);
  // The clock of the test stands at 22:34 UTC, in a browser in New York.
  await expect(dialog.getByLabel("Start", { exact: false })).toHaveValue("2026-12-21T22:45");
  await expect(dialog.getByText("Ends 21 Dec 2026, 23:15 UTC")).toBeVisible();

  await dialog.getByLabel(/Find patient/).fill("oyelaran");
  await dialog.getByRole("button", { name: new RegExp(DIABETIC.mrn) }).click();
  await expect(dialog.getByLabel(/Patient name/)).toHaveValue("Marcus Oyelaran");
  await dialog.getByRole("button", { name: /Book appointment/ }).click();
  await expect(dialog).toHaveCount(0);
  const [booked] = backend.writes.find((w) => w.table === "fhir_appointments")!.rows;
  expect(booked.patient_mrn).toBe(DIABETIC.mrn);
  expect(booked.start_time).toBe("2026-12-21T22:45:00.000Z");
  expect(booked.end_time).toBe("2026-12-21T23:15:00.000Z");
  // It is on the day's grid at once, though the clinic day ends earlier.
  await expect(page.getByRole("button", { name: /22:45 Oyelaran, Marcus/ })).toBeVisible();
});

test("the day grid has a column per provider, and a free slot starts a booking there", async ({
  page,
  backend,
}) => {
  visitToday(backend);
  await open(page, "/admissions-board?tab=scheduling");
  const patel = page.getByRole("region", { name: "Dr. Robert Patel" });
  await expect(patel.getByRole("button", { name: /15:00 Oyelaran, Marcus/ })).toBeVisible();
  // The last column of the clinic day; an hour is 80 pixels and the day starts at 08:00.
  const free = page.getByRole("region", { name: /Alvarado/ }).getByTitle(/Click a free time/);
  await free.click({ position: { x: 60, y: 8 * 80 + 25 } });
  const dialog = page.getByRole("dialog", { name: /Book appointment/ });
  await expect(dialog.getByLabel("Start", { exact: false })).toHaveValue("2026-12-21T16:15");
  await expect(dialog.getByLabel("Provider")).toHaveValue(/Alvarado/);
});

test("an appointment is checked in and moved from its pane", async ({ page, backend }) => {
  const visit = visitToday(backend);
  await open(page, "/admissions-board?tab=scheduling");
  const slot = page.getByRole("button", { name: /15:00 Oyelaran, Marcus/ });
  await slot.click();
  await pane(page).getByRole("button", { name: "Check in" }).click();
  await expect(slot).toContainText("Checked in");
  expect(visit.status).toBe("checked-in");

  await pane(page).getByRole("button", { name: "Reschedule" }).click();
  const form = pane(page).getByRole("form", { name: "Reschedule" });
  await form.getByLabel(/New start/).fill("2026-12-21T09:30");
  // The visit keeps its 45 minutes.
  await expect(form.getByLabel(/New end/)).toHaveValue("2026-12-21T10:15");
  await form.getByLabel(/New end/).fill("2026-12-21T09:00");
  await form.getByRole("button", { name: "Save new time" }).click();
  await expect(form.getByRole("alert")).toContainText("after the start");
  await form.getByLabel(/New start/).fill("2026-12-21T09:45");
  await form.getByRole("button", { name: "Save new time" }).click();
  await expect(page.getByRole("button", { name: /09:45 Oyelaran, Marcus/ })).toContainText(
    "Booked",
  );
  expect(visit.end_time).toBe("2026-12-21T10:30:00.000Z");
});

test("another day and the lists show their own appointments", async ({ page, backend }) => {
  visitToday(backend);
  await open(page, "/admissions-board?tab=scheduling");
  await page.getByRole("button", { name: "Next day" }).click();
  await expect(page.getByRole("button", { name: /Tuesday, 22 Dec 2026/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /14:00 Calloway, Ines/ })).toBeVisible();
  await page.getByRole("button", { name: "List", exact: true }).click();
  const day = page.getByRole("table", { name: "Appointments on 22 Dec 2026" });
  await expect(day.getByRole("row", { name: new RegExp(HYPOXIC.mrn) })).toBeVisible();
  await page.getByRole("button", { name: /^All upcoming/ }).click();
  const upcoming = page.getByRole("table", { name: "Upcoming appointments" });
  await expect(upcoming.getByRole("row", { name: new RegExp(DIABETIC.mrn) })).toBeVisible();
  await page.getByRole("button", { name: /^Completed or cancelled/ }).click();
  await expect(
    page.getByRole("table", { name: /Completed or cancelled/ }).getByText("Completed"),
  ).toBeVisible();
});

test("a day that cannot be read is an error, not a free day", async ({
  page,
  backend,
  problems,
}) => {
  visitToday(backend);
  const handle = backend.handle.bind(backend);
  let down = true;
  backend.handle = (req) =>
    down && req.url.includes("/fhir_appointments")
      ? { ...handle(req), status: 500, body: JSON.stringify({ message: "database is down" }) }
      : handle(req);
  await open(page, "/admissions-board?tab=scheduling");
  const error = page.getByRole("main").getByRole("alert");
  await expect(error).toContainText("database is down");
  await expect(page.getByRole("region", { name: /Day schedule/ })).toHaveCount(0);
  down = false;
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("button", { name: /15:00 Oyelaran, Marcus/ })).toBeVisible();
  const own = problems.splice(0);
  expect(own.filter((p) => !p.includes("status of 500"))).toEqual([]);
});

test("the day grid scrolls in its own box, and a phone opens the day as a list", async ({
  page,
  backend,
}) => {
  visitToday(backend);
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, "/admissions-board?tab=scheduling");
  await expect(page.getByRole("region", { name: /Day schedule/ })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/admissions-board?tab=scheduling");
  await expect(page.getByRole("table", { name: "Appointments on 21 Dec 2026" })).toBeVisible();
  await expectNoSidewaysScroll(page);
});
