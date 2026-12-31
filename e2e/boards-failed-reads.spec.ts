import { expect, test, type Page } from "./fixtures";
import { chooseFacility, expectNoSidewaysScroll, open, pageTab } from "./helpers";
import { CITY, MEMORIAL, PEOPLE, PENICILLIN } from "./mock/data";

/** A read that fails is said in plain words, with a way to try again. It is never 0, "none" or an endless "Loading". */
const REASON = /could not be loaded\. The database has reached its data limit\./;
const RAW = /exceed_egress_quota|egress/;
const here = PEOPLE.filter((p) => p.facility === MEMORIAL).length;

/** Makes the reads of a table fail, all or those whose address matches, until the returned function is called. */
async function failReads(page: Page, table: string, only = /./) {
  const url = `**/rest/v1/${table}?*`;
  let failing = true;
  await page.route(url, (route) => {
    const read = ["GET", "HEAD"].includes(route.request().method());
    return failing && read && only.test(route.request().url())
      ? route.fulfill({
          status: 402,
          json: { message: "exceed_egress_quota" },
          headers: { "access-control-allow-origin": "*" },
        })
      : route.fallback();
  });
  return () => {
    failing = false;
  };
}

test.afterEach(({ problems }) => {
  // The browser reports each refused request itself; nothing else may go wrong.
  const others = problems.filter((p) => !/status of 402/.test(p));
  problems.length = 0;
  problems.push(...others);
});

const card = (page: Page, label: string) =>
  page.locator("section > div").filter({ hasText: new RegExp(`^${label}`, "i") });

test("nursing: no count is 0 while the board loads", async ({ page, backend }) => {
  const release = [backend.hold("patients"), backend.hold("bed_management")];
  await open(page, "/nursing-board");
  for (const label of ["Total Patients", "Critical Alerts", "Available Beds"])
    await expect(card(page, label)).toContainText("Loading");
  await expect(page.getByText(/\b0 of 0\b/)).toHaveCount(0);
  release.forEach((r) => r());
  await expect(page.getByText(`${here} of ${here} patients`)).toBeVisible();
  await expect(card(page, "Total Patients")).toContainText(String(here));
});

test("nursing: a failed read shows one message without a table, and Retry reads again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recover = await failReads(page, "bed_management");
  await open(page, "/nursing-board");
  await expect(page.getByText(REASON)).toBeVisible();
  await expect(page.getByText(RAW)).toHaveCount(0);
  await expect(page.getByRole("columnheader")).toHaveCount(0);
  await expect(page.getByText("Floor census empty")).toHaveCount(0);
  await expect(card(page, "Critical Alerts")).toContainText("—");
  await expect(card(page, "Available Beds")).toContainText("could not be counted");
  await expectNoSidewaysScroll(page);
  recover();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("cell", { name: PENICILLIN.mrn })).toBeVisible();
  await expect(page.getByText(REASON)).toHaveCount(0);
  await expect(card(page, "Available Beds")).toContainText("beds open");
});

test("nursing on a phone: the buttons of a row are 40 px high", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/nursing-board");
  const row = page.getByRole("row", { name: PENICILLIN.mrn });
  for (const button of [
    row.getByRole("link", { name: "Open Chart" }),
    row.getByRole("button", { name: /^Discharge/ }),
  ])
    await expect.poll(async () => (await button.boundingBox())?.height).toBeGreaterThanOrEqual(40);
});

test("physician: the census count is unknown while loading and after a failure, and Retry reads again", async ({
  page,
  backend,
}) => {
  const release = backend.hold("patients");
  await open(page, "/physician-board");
  const census = page.getByRole("complementary");
  await expect(census.getByText("Loading", { exact: true })).toHaveCount(1);
  await expect(census.getByText("0", { exact: true })).toHaveCount(0);
  const recover = await failReads(page, "patients");
  release();
  await open(page, "/physician-board");
  await expect(census.getByText(REASON)).toBeVisible();
  await expect(page.getByText(RAW)).toHaveCount(0);
  await expect(census.getByText("—", { exact: false }).first()).toBeVisible();
  await expect(census.getByText("0", { exact: true })).toHaveCount(0);
  await expect(census.getByText(/No patients are currently admitted/)).toHaveCount(0);
  recover();
  await census.getByRole("button", { name: "Retry" }).click();
  await expect(census.getByRole("button", { name: /Tobias Fenwick/ })).toBeVisible();
  await expect(census.getByText(String(here), { exact: true })).toBeVisible();
});

test("bed board: counts are not 0 while loading or after a failure", async ({ page, backend }) => {
  const release = backend.hold("bed_management");
  await open(page, "/admissions-board?tab=beds");
  const board = page.getByRole("dialog");
  const available = board.locator("span").filter({ hasText: /^\s*Available/ });
  await expect(available).toContainText("…");
  await expect(available).not.toContainText("0");
  const recover = await failReads(page, "bed_management");
  await page.reload();
  release();
  await expect(board.getByText(REASON)).toBeVisible();
  await expect(available).toContainText("—");
  await expect(board.getByText(/No beds are set up/)).toHaveCount(0);
  recover();
  await board.getByRole("button", { name: "Retry" }).click();
  await expect(board.getByText("101-A")).toBeVisible();
  await expect(available).toContainText(/\d/);

  // The board reads again every 15 seconds; when that fails the beds stay, and it says so.
  await failReads(page, "bed_management");
  await page.clock.fastForward(16_000);
  await expect(board.getByText(/data limit\. The beds below may be out of date/)).toBeVisible();
  await expect(board.getByText("101-A")).toBeVisible();
});

test("admissions home: a failure ends the loading state, here and in the bar above", async ({
  page,
}) => {
  const recover = await failReads(page, "bed_management");
  await open(page, "/admissions-board");
  const home = page.getByTestId("desk-home");
  await expect(home.getByText(REASON)).toBeVisible();
  await expect(page.getByText(/^Loading…$|Counting beds/)).toHaveCount(0);
  await expect(page.getByText("Beds could not be counted")).toBeVisible();
  await expect(home.getByText("…", { exact: true })).toHaveCount(0);
  recover();
  await home.getByRole("button", { name: "Retry" }).click();
  await expect(home.getByText(REASON)).toHaveCount(0);
  await expect(page.getByText(/\d+ \/ \d+ beds open/)).toBeVisible();
});

test("admissions home: a facility without beds says so", async ({ page, backend }) => {
  backend.tables.bed_management = [];
  await open(page, "/admissions-board");
  await expect(page.getByText("No beds set up")).toBeVisible();
  await expect(page.getByText("Counting beds")).toHaveCount(0);
});

test("admissions: lists that could not be read show the message and no heading row", async ({
  page,
}) => {
  const recover = await failReads(page, "patients");
  await failReads(page, "fhir_appointments");
  await open(page, "/admissions-board?tab=roster");
  await expect(page.getByText(REASON).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("columnheader")).toHaveCount(0);
  recover();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("cell", { name: PENICILLIN.mrn })).toBeVisible();
  // A refresh that fails keeps the rows and says so.
  await failReads(page, "patients");
  await page.getByRole("button", { name: "Refresh the census" }).click();
  await expect(page.getByText(/The rows below may be out of date/)).toBeVisible();
  await expect(page.getByRole("cell", { name: PENICILLIN.mrn })).toBeVisible();
  // But the rows of one facility never stand under the name of another.
  await chooseFacility(page, CITY);
  await expect(page.getByText(REASON).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: PENICILLIN.mrn })).toHaveCount(0);

  await pageTab(page, "Scheduling").click();
  await expect(page.getByText(REASON).filter({ visible: true })).toHaveCount(2);
  await expect(page.getByRole("columnheader")).toHaveCount(0);
  await expect(page.getByText(RAW)).toHaveCount(0);
});

test("worklists: a list that could not be read gives the reason in plain words", async ({
  page,
}) => {
  await failReads(page, "critical_result_acks");
  await open(page, "/worklists");
  await expect(page.getByText(/could not be read.*reached its data limit/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.getByText(RAW)).toHaveCount(0);
});

async function admit(page: Page) {
  await open(page, "/admissions-board?tab=admit");
  const form = page.getByRole("dialog");
  await form.getByLabel(/^First Name/).fill("Rosalind");
  await form.getByLabel(/^Last Name/).fill("Achterberg");
  await form.getByLabel(/^Age/).fill("44");
  await form.getByLabel(/^Biological Sex/).selectOption("Female");
  await form.getByPlaceholder(/Severe chest pain/).fill("Ankle swelling");
  return form;
}

test("admit: beds that could not be read are not called full, and nobody is admitted", async ({
  page,
  backend,
}) => {
  await failReads(page, "bed_management");
  const form = await admit(page);
  const submit = form.getByRole("button", { name: /^Admit Patient/ });
  for (const room of ["", "105-B"]) {
    await form.getByPlaceholder("Any free bed").fill(room);
    await submit.click();
    await expect(form.getByRole("alert")).toHaveText(
      /^The beds could not be loaded\. The database has reached its data limit\. The patient was not admitted\.$/,
    );
  }
  await expect(submit).toBeEnabled();
  // The message is in the dialog only: a pop-up would cover this button.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(backend.writes.filter((w) => w.table === "patients")).toEqual([]);
});

test("admit: full beds are refused in the dialog, without a pop-up", async ({ page, backend }) => {
  for (const bed of backend.tables.bed_management) bed.status = "Occupied";
  const form = await admit(page);
  await form.getByRole("button", { name: /^Admit Patient/ }).click();
  await expect(form.getByRole("alert")).toContainText("No empty beds");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(backend.writes.filter((w) => w.table === "patients")).toEqual([]);
});

test("admit: the reserved bed is not looked up again, so a failed read afterwards changes nothing", async ({
  page,
  backend,
}) => {
  await failReads(page, "bed_management", /current_patient_mrn=eq\./);
  const form = await admit(page);
  await form.getByRole("button", { name: /^Admit Patient/ }).click();
  await expect(page.getByText("Patient admitted")).toBeVisible();
  await expect(page.getByText(/Beds could not be checked|No empty beds available/)).toHaveCount(0);
  const patient = backend.tables.patients.find((p) => p.last_name === "Achterberg");
  expect(patient).toBeTruthy();
  const beds = backend.tables.bed_management.filter((b) => b.current_patient_mrn === patient!.mrn);
  expect(beds).toHaveLength(1);
});

test("a phone shows who acknowledged a result and the action taken without scrolling sideways", async ({
  page,
  backend,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  backend.tables.critical_result_acks = [
    {
      id: "ack-long",
      facility_name: MEMORIAL,
      result_kind: "lab",
      result_id: "old-lab",
      mrn: PENICILLIN.mrn,
      result_summary: "Potassium: 6.9 mmol/L (reference 3.5–5.1)",
      resulted_at: "2026-12-21T20:00:00Z",
      acknowledged_at: "2026-12-21T20:20:00Z",
      acknowledged_by: "Maximiliana-Alexandrina Featherstonehaugh-Wolfeschlegelstein, RN",
      acknowledged_role: "RN",
      read_back_text: "Tobias Fenwick, potassium six point nine, 6.9 mmol/L",
      action_taken: "Physician notified by phone; repeat sample sent and calcium gluconate given",
      action: "acknowledge",
      retracts_id: null,
    },
  ];
  await open(page, "/worklists");
  const row = page.getByRole("row", { name: /6\.9 mmol\/L \(reference/ });
  for (const text of [
    /6\.9 mmol\/L \(reference/,
    /Acknowledged by: .*Wolfeschlegelstein/,
    /Action taken: .*calcium gluconate/,
  ])
    await expect(row.getByText(text).filter({ visible: true })).toBeInViewport({ ratio: 1 });
});
