import { expect, test } from "./fixtures";
import { open } from "./helpers";
import { DIABETIC, DISCHARGED } from "./mock/data";

test("the desk lists who is expected today and checks them in", async ({ page, backend }) => {
  const visit = backend.tables.fhir_appointments.find((a) => a.id === "today")!;
  // "Today" is the UTC day; the clock stands at 22:34 UTC.
  visit.start_time = "2026-12-21T23:00:00.000Z";
  await open(page, "/admissions-board");
  const row = page
    .getByRole("table", { name: "Expected arrivals" })
    .getByRole("row", { name: /Oyelaran, Marcus/ });
  await expect(row).toContainText(DIABETIC.mrn);
  await expect(row).toContainText("Booked");
  await row.getByRole("button", { name: /^Check in/ }).click();
  await expect(row).toContainText("Checked in");
  expect(visit.status).toBe("checked-in");
  await expect(row.getByRole("button", { name: /^Check in/ })).toHaveCount(0);
});

test("the census keeps admitted and discharged patients apart and is searched by any detail", async ({
  page,
}) => {
  await open(page, "/admissions-board?tab=roster");
  const census = page.getByRole("table", { name: "Patient census" });
  const search = page.getByRole("searchbox", { name: /Search the census/ });
  await expect(census.getByRole("row", { name: /Oyelaran, Marcus/ })).toBeVisible();
  await expect(census).not.toContainText(DISCHARGED.mrn);
  await search.fill(`oyelaran ${DIABETIC.mrn}`);
  await expect(census.getByRole("row")).toHaveCount(2);
  await search.fill("");
  await page.getByRole("button", { name: /^Discharged/ }).click();
  await expect(census.getByRole("row", { name: new RegExp(DISCHARGED.mrn) })).toBeVisible();
});

test("a free bed starts an admission to that bed, and an occupied one opens the chart", async ({
  page,
}) => {
  await open(page, "/admissions-board?tab=beds");
  const beds = page.getByRole("table", { name: "Beds" });
  // No isolation list is published in this network, so nobody may read as "not in isolation".
  await expect(page.getByText(/Isolation is not known/)).toBeVisible();
  await expect(beds.getByRole("row", { name: /Oyelaran, Marcus/ })).toContainText("Not known");
  await beds.getByRole("button", { name: "Admit a patient to 105-B" }).click();
  await expect(page.getByPlaceholder("Any free bed")).toHaveValue("105-B");

  await open(page, "/admissions-board?tab=beds");
  await beds.getByRole("row", { name: /Oyelaran, Marcus/ }).click();
  await expect(page).toHaveURL(new RegExp(`/patient/${DIABETIC.mrn}`));
});

test("beds that cannot be read are an error, not an empty ward", async ({
  page,
  backend,
  problems,
}) => {
  const handle = backend.handle.bind(backend);
  let down = true;
  backend.handle = (req) =>
    down && req.url.includes("/bed_management")
      ? { ...handle(req), status: 500, body: JSON.stringify({ message: "database is down" }) }
      : handle(req);
  await open(page, "/admissions-board?tab=beds");
  const error = page.getByRole("main").getByRole("alert");
  await expect(error).toContainText("database is down");
  await expect(page.getByText(/No beds/)).toHaveCount(0);
  down = false;
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("table", { name: "Beds" }).getByText("105-B")).toBeVisible();
  const own = problems.splice(0);
  expect(own.filter((p) => !p.includes("status of 500"))).toEqual([]);
});
