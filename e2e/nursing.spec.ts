import type { Locator } from "@playwright/test";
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

/** Nothing of the item may be past the right edge of the phone, or of the table it scrolls in. */
const onScreen = (item: Locator) => expect(item).toBeInViewport({ ratio: 1 });

test("a phone shows an overdue critical result, its button and why a drug is held without scrolling sideways", async ({
  page,
  backend,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const [due] = backend.replies.open_critical_results({}) as Record<string, unknown>[];
  backend.replies.open_critical_results = () => [
    { ...due, resulted_at: "2026-12-21T20:34:30Z" },
    {
      ...due,
      result_kind: "imaging",
      result_id: "rad-long",
      test_name: "CT Head without contrast",
      result_text: "Acute intraparenchymal haemorrhage with midline shift.",
      reference_range: null,
      mrn: "MRN-100001",
      patient_name: "Maximiliana-Alexandrina Featherstonehaugh-Wolfeschlegelstein",
    },
  ];
  await open(page, "/worklists");
  const overdue = page.getByRole("row", { name: /Marcus Oyelaran/ });
  await expect(overdue).toContainText(/OVERDUE by 1 h/);
  await onScreen(overdue.getByText("CRITICAL lab"));
  await onScreen(overdue.getByText(/6\.9 mmol\/L/));
  await onScreen(overdue.getByRole("button", { name: /Acknowledge/ }));
  const long = page.getByRole("row", { name: /Featherstonehaugh/ });
  await onScreen(long.getByText(/midline shift/));
  await onScreen(long.getByRole("button", { name: /Acknowledge/ }));

  await open(page, "/worklists?tab=pharmacy");
  const held = page.getByRole("row", { name: /Amoxicillin/ }).getByText(/Held/);
  await onScreen(held.filter({ visible: true }));
});

test("a phone shows the drug and dose beside an overdue dose", async ({ page, backend }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const order = backend.tables.medication_orders.find((m) => m.id === "med-azithromycin")!;
  backend.tables.medication_orders.push({
    ...order,
    id: "med-overdue",
    medication_name: "Hydrochlorothiazide",
    drug_name: "Hydrochlorothiazide",
    // Given yesterday evening, once a day: the next dose is late. The simulation gives late first doses by itself.
    status: "Administered",
    created_at: "2026-12-20T19:00:00Z",
    administered_at: "2026-12-20T20:00:00Z",
    verified_by: "Elena Rostova, PharmD",
  });
  await open(page, "/worklists?tab=medication");
  const row = page.getByRole("row", { name: /Hydrochlorothiazide/ });
  await expect(row).toContainText(/OVERDUE by/);
  await onScreen(row.getByText("Hydrochlorothiazide"));
  await onScreen(row.getByText(/500 mg/));
  await onScreen(row.getByText("Repeat dose").filter({ visible: true }));
});
