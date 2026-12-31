import { expect, test } from "./fixtures";
import { open } from "./helpers";
import { HYPOXIC, PENICILLIN } from "./mock/data";

const fenwick = /Tobias Fenwick/;

test("nobody is selected for orders until a patient is chosen", async ({ page }) => {
  await open(page, "/physician-board");
  await expect(page.getByRole("button", { name: fenwick })).toBeVisible();
  await expect(page.getByText("Select a patient from the census")).toBeVisible();
  await expect(page.getByText("CPOE: Write New Orders")).toHaveCount(0);
});

test("a transfer is requested, never carried out as a discharge", async ({ page, backend }) => {
  await open(page, "/physician-board");
  await page.getByRole("button", { name: fenwick }).click();
  const actions = page.getByRole("dialog", { name: /Clinical Actions/ });
  await expect(actions).toContainText("Penicillin (Hives)");

  await actions.getByRole("button", { name: "Discharge Patient" }).click();
  await expect(actions).toContainText("Discharge to Home");
  await expect(actions).not.toContainText(/ICU|SNF/);
  await actions.getByRole("button", { name: "Back" }).click();

  await actions.getByRole("button", { name: "Request Transfer" }).click();
  const transfer = page.getByRole("dialog", { name: /Transfer/ });
  await expect(transfer).toContainText(PENICILLIN.mrn);
  await transfer.getByRole("textbox").fill("Needs a service this hospital does not have");
  await transfer.getByRole("button", { name: "Submit Request" }).click();
  await expect(transfer).toBeHidden();

  const [request] = backend.writes.filter((w) => w.table === "patient_transfers");
  expect(request.rows[0]).toMatchObject({
    patient_mrn: PENICILLIN.mrn,
    status: "Pending Approval",
  });
  expect(backend.calls.filter((c) => /discharge/.test(c.name))).toEqual([]);
  expect(backend.tables.patients.find((p) => p.mrn === PENICILLIN.mrn)?.status).toBe("Admitted");
});

test("the census shows the same alerts as the nursing board", async ({ page }) => {
  await open(page, "/physician-board");
  await expect(
    page.getByRole("button", { name: new RegExp(`${HYPOXIC.last}.*Hypoxia Alert`, "s") }),
  ).toBeVisible();
});
