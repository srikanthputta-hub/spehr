import { expect, test } from "./fixtures";
import { open, switchRole } from "./helpers";
import { DIABETIC, PENICILLIN } from "./mock/data";

test("the lab queue shows LOINC codes for waiting and finished tests", async ({ page }) => {
  await open(page, "/lab-board");
  await expect(
    page.getByRole("listitem").filter({ hasText: PENICILLIN.mrn }).filter({ hasText: "1988-5" }),
  ).toBeVisible();
  const potassium = page.getByRole("row").filter({ hasText: "2823-3" });
  await expect(potassium).toContainText(DIABETIC.mrn);
  await expect(potassium).toContainText("CRITICAL");
});

test("a held order says why, and nothing can approve it", async ({ page, backend }) => {
  await open(page, "/pharmacy-queue");
  const main = page.getByRole("main");
  await expect(page.getByRole("row", { name: /Metformin/ })).toBeVisible();
  const approve = main.getByRole("button", { name: /Approve & Verify/ });
  // The order that waits is chosen at first, and its panel shows the allergies on file.
  await expect(main.getByRole("button", { name: /Azithromycin/, pressed: true })).toBeVisible();
  await expect(main.getByTestId("rx-allergies")).toContainText(/Penicillin.*Hives/);
  await expect(approve).toBeEnabled();

  const held = main.getByRole("button", { name: /Amoxicillin/ });
  await expect(held).toContainText(/Risk 90/);
  await held.click();
  await expect(main.getByTestId("rx-held")).toContainText(
    "Allergy conflict: Amoxicillin matches Penicillin",
  );
  await expect(approve).toHaveCount(0);
  await expect(main.getByRole("button", { name: /Reject Order/ })).toHaveCount(0);
  expect(backend.writes.filter((w) => w.table === "medication_orders")).toEqual([]);
});

test("an approval reports what the database made of it", async ({ page, backend }) => {
  await open(page, "/pharmacy-queue");
  // The database's own safety gate holds the order in the write that approves it.
  const handle = backend.handle.bind(backend);
  let gated = false;
  backend.handle = (req) => {
    if (req.method === "PATCH" && req.body?.includes('"Approved"') && !gated) {
      gated = true;
      req = { ...req, body: req.body.replace('"Approved"', '"HELD_SAFETY_REVIEW"') };
    }
    return handle(req);
  };
  await page.getByRole("button", { name: /Approve & Verify/ }).click();
  await expect(page.getByText("Not released: held for safety review")).toBeVisible();
  await expect(page.getByText(/released to the MAR/)).toHaveCount(0);
  const order = () => backend.tables.medication_orders.find((o) => o.id === "med-azithromycin")!;
  await expect.poll(() => order().verified_by).toBeNull();
  expect(order().status).toBe("HELD_SAFETY_REVIEW");
});

test("rejecting an order takes a reason, and keeps it", async ({ page, backend }) => {
  await open(page, "/pharmacy-queue");
  await page.getByRole("button", { name: "Reject Order" }).click();
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Reject order" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/Reason/).fill("Interacts with his amiodarone");
  await confirm.click();
  await expect(page.getByText("Order rejected", { exact: true }).first()).toBeVisible();
  expect(backend.tables.medication_orders.find((o) => o.id === "med-azithromycin")!.status).toBe(
    "REJECTED",
  );
  const kept = backend.writes.filter((w) => w.table === "cds_overrides").flatMap((w) => w.rows);
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ decision: "Rejected", reason: "Interacts with his amiodarone" });
});

test("an ordered test is collected, run and released with a value, unit and flag", async ({
  page,
  backend,
}) => {
  await open(page, "/lab-board");
  const row = page.getByRole("listitem").filter({ hasText: "1988-5" });
  await expect(row.getByRole("button", { name: /Submit/ })).toHaveCount(0);
  await row.getByRole("button", { name: /Collect specimen/ }).click();
  const order = () => backend.tables.lab_orders.find((o) => o.id === "lab-crp")!;
  await expect.poll(() => order().status).toBe("Processing");
  const collected = order().collected_at;
  expect(collected).toBeTruthy();

  await row.getByRole("button", { name: /Run Sample/ }).click();
  await row.getByRole("button", { name: /Submit/ }).click();
  await expect(page.getByText(/Official report posted/)).toBeVisible();
  expect(order()).toMatchObject({ status: "Reported", collected_at: collected });
  expect(order().results_data).toEqual([
    {
      test: "C-Reactive Protein",
      value: expect.stringMatching(/^\d/),
      unit: "mg/L",
      range: expect.any(String),
      flag: expect.stringMatching(/^(H|L|CRITICAL|NORMAL)$/),
    },
  ]);
});

test("a culture is not given a made-up result", async ({ page, backend }) => {
  backend.tables.lab_orders.push({
    ...backend.tables.lab_orders.find((o) => o.id === "lab-lactate")!,
    id: "lab-culture",
    test_type: "Blood culture",
    loinc_code: "600-7",
    loinc_display: "Blood culture",
  });
  await open(page, "/lab-board");
  const row = page.getByRole("listitem").filter({ hasText: "600-7" });
  await expect(row).toContainText(/cannot be simulated/);
  await expect(row.getByRole("button", { name: /Run Sample|Submit/ })).toHaveCount(0);
});

test("opening another department does not change who is signed in", async ({ page }) => {
  await open(page, "/nursing-board");
  await switchRole(page, /Clinical Ancillary Services/);
  await expect(page).toHaveURL(/ancillary-services/);
  const role = () => page.evaluate(() => localStorage.getItem("spehr.activeRole"));
  expect(await role()).toBe("PharmD");
  await open(page, "/lab-board");
  await expect(page.getByRole("heading", { level: 1, name: /Laboratory/ })).toBeVisible();
  expect(await role()).toBe("PharmD");
  await page.getByRole("link", { name: /Back to Ancillary Services/ }).click();
  await expect(page).toHaveURL(/ancillary-services/);
});

// Not on main yet: RxNorm codes in the pharmacy queue. Drugs are coded in RxNorm; LOINC applies to the lab only.
test.fixme("the pharmacy queue shows RxNorm codes", async ({ page }) => {
  await open(page, "/pharmacy-queue");
  await expect(page.getByText(/RxNorm\D*18631/)).toBeVisible();
});

test("a critical result waits on the worklist until someone acknowledges it", async ({ page }) => {
  await open(page, "/worklists");
  const main = page.getByRole("main");
  await expect(main.getByText(/6\.9 mmol\/L/).first()).toBeVisible();
  await expect(main.getByText(/Marcus Oyelaran/).first()).toBeVisible();
});
