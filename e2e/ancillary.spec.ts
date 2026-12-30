import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll, open, railLink } from "./helpers";
import { DIABETIC, PENICILLIN } from "./mock/data";

test("the lab lists open and critical tests, and the pane shows the LOINC code", async ({
  page,
}) => {
  await open(page, "/lab-board");
  const main = page.getByRole("main");
  await expect(main.getByRole("row", { name: /C-Reactive Protein/ })).toContainText(PENICILLIN.mrn);
  await expect(main.getByRole("region", { name: /C-Reactive Protein/ })).toContainText("1988-5");
  await main.getByRole("button", { name: /^Critical 1/ }).click();
  const potassium = main.getByRole("row", { name: /Potassium/ }).first();
  await expect(potassium).toContainText(DIABETIC.mrn);
  await expect(potassium).toContainText("6.9 mmol/L CRITICAL H");
  await expect(main.getByRole("region", { name: /Potassium/ })).toContainText("2823-3");
});

test("a held order says why, and nothing can approve it", async ({ page, backend }) => {
  await open(page, "/pharmacy-queue");
  const main = page.getByRole("main");
  const verify = main.getByRole("button", { name: "Verify", exact: true });
  // The order that waits longest is open at first, and its pane shows the allergies on file.
  await expect(main.getByRole("region", { name: /Azithromycin/ })).toBeVisible();
  await expect(main.getByTestId("rx-allergies")).toContainText(/Penicillin.*Hives/);
  await expect(verify).toBeEnabled();
  await expect(main.getByRole("row", { name: /Amoxicillin/ })).toHaveCount(0);

  await main.getByRole("button", { name: /On hold 1/ }).click();
  await expect(main.getByRole("row", { name: /Amoxicillin/ })).toContainText(
    "Allergy conflict: Amoxicillin matches Penicillin",
  );
  await expect(main.getByTestId("rx-held")).toContainText(
    "Allergy conflict: Amoxicillin matches Penicillin",
  );
  await expect(main.getByTestId("rx-held")).toContainText(/Risk score 90/);
  await expect(verify).toHaveCount(0);
  await expect(main.getByRole("button", { name: /Reject…/ })).toHaveCount(0);
  expect(backend.writes.filter((w) => w.table === "medication_orders")).toEqual([]);

  await main.getByRole("button", { name: /Dispensed or given/ }).click();
  await expect(main.getByRole("row", { name: /Metformin/ })).toBeVisible();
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
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Not released: held for safety review")).toBeVisible();
  await expect(page.getByText(/released to the MAR/)).toHaveCount(0);
  const order = () => backend.tables.medication_orders.find((o) => o.id === "med-azithromycin")!;
  await expect.poll(() => order().verified_by).toBeNull();
  expect(order().status).toBe("HELD_SAFETY_REVIEW");
});

test("rejecting an order takes a reason, and keeps it", async ({ page, backend }) => {
  await open(page, "/pharmacy-queue");
  await page.getByRole("button", { name: "Reject…" }).click();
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

test("an ordered test is collected, simulated, verified and released with a value, unit and flag", async ({
  page,
  backend,
}) => {
  await open(page, "/lab-board");
  const main = page.getByRole("main");
  const pane = main.getByRole("region", { name: /C-Reactive Protein/ });
  await expect(pane.getByRole("button", { name: /Release/ })).toHaveCount(0);
  await pane.getByRole("button", { name: "Collect specimen" }).click();
  const order = () => backend.tables.lab_orders.find((o) => o.id === "lab-crp")!;
  await expect.poll(() => order().status).toBe("Processing");
  const collected = order().collected_at;
  expect(collected).toBeTruthy();

  await main.getByRole("button", { name: /^In process/ }).click();
  await main.getByRole("row", { name: /Fenwick, Tobias/ }).click();
  await pane.getByRole("button", { name: "Run simulated result" }).click();
  // A result is not on the chart until a person has verified it.
  await expect(main.getByRole("button", { name: /^To verify 1/, pressed: true })).toBeVisible();
  expect(order().status).toBe("Processing");
  await pane.getByRole("button", { name: "Release result" }).click();
  await expect(page.getByText("Result released: C-Reactive Protein")).toBeVisible();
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

test("a result entered by hand needs a number, is flagged, and shows the value before it", async ({
  page,
  backend,
}) => {
  backend.tables.lab_orders.push({
    ...backend.tables.lab_orders.find((o) => o.id === "lab-lactate")!,
    id: "lab-lactate-before",
    status: "Reported",
    result_value: "Lactate: 3.1 mmol/L [H]  (Reference 0.5–2.2 mmol/L)",
    created_at: "2026-12-21T18:00:00.000Z",
    resulted_at: "2026-12-21T18:30:00.000Z",
  });
  await open(page, "/lab-board");
  const main = page.getByRole("main");
  await main.getByRole("button", { name: /^In process 1/ }).click();
  const pane = main.getByRole("region", { name: /Lactate/ });
  const send = pane.getByRole("button", { name: "Send to verification" });
  await expect(pane.getByRole("row", { name: /Lactate/ })).toContainText("3.1 mmol/L H");
  await expect(send).toBeDisabled();
  const value = pane.getByRole("textbox", { name: /Lactate/ });
  await value.fill("high");
  await expect(send).toBeDisabled();
  await value.fill("4.6");
  await pane.getByRole("checkbox", { name: "Critical" }).check();
  await send.click();
  await expect(pane.getByText("Critical result.")).toBeVisible();
  await expect(pane.getByRole("row", { name: /Lactate/ })).toContainText("4.6 mmol/L CRITICAL H");
  await pane.getByRole("button", { name: "Release result" }).click();
  await expect(page.getByText("Result released: Lactate")).toBeVisible();
  const order = backend.tables.lab_orders.find((o) => o.id === "lab-lactate")!;
  expect(order).toMatchObject({
    status: "Reported",
    result_value: "Lactate: 4.6 mmol/L [CRITICAL]",
  });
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
  const main = page.getByRole("main");
  await main.getByRole("button", { name: /^In process 2/ }).click();
  await main.getByRole("row", { name: /Blood culture/ }).click();
  const pane = main.getByRole("region", { name: /Blood culture/ });
  await expect(pane).toContainText(/cannot be simulated/);
  await expect(pane.getByRole("button")).toHaveCount(0);
});

test("a study is read with its priors and allergies, and signed once", async ({
  page,
  backend,
}) => {
  const chest = backend.tables.radiology_orders.find((o) => o.id === "rad-chest")!;
  backend.tables.radiology_orders.push(
    { ...chest, id: "rad-prior", patient_mrn: DIABETIC.mrn, impression: "Clear lungs in 2025." },
    {
      ...chest,
      id: "rad-ct",
      patient_mrn: PENICILLIN.mrn,
      exam_type: "CT Abdomen/Pelvis",
      modality: "CT",
      priority: "STAT",
      status: "ordered",
      impression: null,
      report_text: null,
      ordered_at: "2026-12-21T22:30:00.000Z",
    },
  );
  await open(page, "/radiology-board");
  const main = page.getByRole("main");
  // The STAT study is first although it has waited least.
  await expect(main.getByRole("row").nth(1)).toContainText("CT Abdomen/Pelvis");
  const allergies = main.getByTestId("rad-allergies");
  await expect(allergies).toContainText("Contrast not stated");
  await expect(allergies).toContainText("No contrast allergy recorded. Allergic to Penicillin");

  await main.getByRole("row", { name: /Hyperglycemia/ }).click();
  const pane = main.getByRole("region", { name: "Study: Chest X-ray" });
  await expect(pane).toContainText("Clear lungs in 2025.");
  const signed = pane.getByRole("button", { name: "Sign report" });
  await pane.getByLabel("Findings").fill("Lungs are clear.");
  await expect(signed).toBeDisabled();
  await pane.getByRole("textbox", { name: /Impression/ }).fill("No acute abnormality.");
  const order = backend.tables.radiology_orders.find((o) => o.id === "rad-abdomen")!;

  // The scheduled reporting job was faster: its report stays.
  Object.assign(order, { status: "Reported", impression: "Released by the job." });
  await signed.click();
  await expect(page.getByText("Nothing was signed")).toBeVisible();
  expect(order.impression).toBe("Released by the job.");
});

test("a report the simulation composed is filled in to be read, not signed by itself", async ({
  page,
  backend,
}) => {
  const order = backend.tables.radiology_orders.find((o) => o.id === "rad-abdomen")!;
  Object.assign(order, {
    pending_impression: "Large left pneumothorax.",
    pending_report:
      "EXAM: Chest X-ray\n\nFINDINGS:\nLeft lung collapsed.\n\nIMPRESSION:\nLarge left pneumothorax.\n\nCRITICAL RESULT: communicated directly to Dr. Robert Patel by the reporting radiologist.",
    pending_critical: true,
  });
  await open(page, "/radiology-board");
  const main = page.getByRole("main");
  await expect(main.getByText("Large left pneumothorax.")).toHaveCount(0);
  await main.getByRole("button", { name: "Fill in simulated report" }).click();
  await expect(main.getByLabel("Findings")).toHaveValue(/Left lung collapsed\.$/);
  await expect(main.getByRole("textbox", { name: /Impression/ })).toHaveValue(
    "Large left pneumothorax.",
  );
  expect(order.status).toBe("ordered");
  await main.getByRole("button", { name: "Sign report" }).click();
  await main.getByRole("button", { name: /^Critical 1/ }).click();
  await expect(main.getByRole("row", { name: /Oyelaran/ })).toContainText("CRITICAL");
});

test("a signed report is on the reported list, without a reader nobody recorded", async ({
  page,
  backend,
}) => {
  await open(page, "/radiology-board");
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: /Impression/ }).fill("No acute abnormality.");
  await main.getByRole("button", { name: "Sign report" }).click();
  await expect(page.getByText("Report signed: Chest X-ray")).toBeVisible();
  expect(backend.tables.radiology_orders.find((o) => o.id === "rad-abdomen")).toMatchObject({
    status: "Reported",
    impression: "No acute abnormality.",
    report_text: "No acute abnormality.",
  });
  await main.getByRole("button", { name: /^Reported 2/ }).click();
  const row = main.getByRole("row", { name: new RegExp(DIABETIC.mrn) });
  await expect(row).toContainText("No acute abnormality.");
  await expect(row).toContainText("Not recorded");
});

test("the departments are listed with what waits in each", async ({ page }) => {
  await open(page, "/ancillary-services");
  const main = page.getByRole("main");
  await expect(main.getByRole("row", { name: /Pharmacy/ })).toContainText(
    /1 to verify.*1 on hold for safety review/,
  );
  await expect(main.getByRole("row", { name: /Laboratory/ })).toContainText(
    /1 to collect.*1 critical not acknowledged/,
  );
  await main.getByRole("link", { name: "Radiology", exact: true }).click();
  await expect(page).toHaveURL(/radiology-board/);
});

test("the department pages fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/ancillary-services", "/lab-board", "/radiology-board"]) {
    await open(page, path);
    await expect(page.getByRole("row").nth(1)).toBeVisible();
    await expectNoSidewaysScroll(page);
  }
});

test("a queue that cannot be read says so and shows no zero", async ({
  page,
  backend,
  problems,
}) => {
  const handle = backend.handle.bind(backend);
  backend.handle = (req) =>
    /\/(lab|radiology)_orders/.test(req.url)
      ? {
          status: 400,
          headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
          body: '{"message":"no access"}',
        }
      : handle(req);
  for (const path of ["/lab-board", "/radiology-board"]) {
    await open(page, path);
    const main = page.getByRole("main");
    await expect(main.getByRole("alert")).toContainText("no access");
    await expect(main.getByRole("button", { name: /^(To collect|To read) …/ })).toBeVisible();
    await expect(main.getByText(/^Nothing to/)).toHaveCount(0);
  }
  await open(page, "/ancillary-services");
  await expect(page.getByRole("row", { name: /Laboratory/ })).toContainText("could not be read");
  // The browser logs every refused request.
  problems.length = 0;
});

test("opening another department does not change who is signed in", async ({ page }) => {
  await open(page, "/pharmacy-queue");
  const user = page.getByTestId("user-menu");
  const pharmacist = await user.innerText();
  await railLink(page, "Laboratory").click();
  await expect(page.getByRole("heading", { level: 1, name: /Lab/ })).toBeVisible();
  expect(await user.innerText()).toBe(pharmacist);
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
