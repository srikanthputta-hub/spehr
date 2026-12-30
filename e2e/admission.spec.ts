import { expect, test, type Page } from "./fixtures";
import { open } from "./helpers";
import type { Backend } from "./mock/backend";
import { DIABETIC } from "./mock/data";

// The code service knows the complaint; without a code the simulation reports an error after the admission.
test.beforeEach(({ backend }) => {
  const handle = backend.handle.bind(backend);
  backend.handle = (req) =>
    req.url.includes("/umls-proxy")
      ? {
          ...handle(req),
          body: JSON.stringify({ result: { results: [{ ui: "26237000", name: "Ankle edema" }] } }),
        }
      : handle(req);
});

/** The admission form with everything it requires, for a patient nobody asked about allergies. */
async function newPatient(page: Page) {
  await open(page, "/admissions-board?tab=admit");
  const form = page.getByRole("form", { name: "Admit patient" });
  await form.getByLabel(/^First name/).fill("Rosalind");
  await form.getByLabel(/^Last name/).fill("Achterberg");
  await form.getByLabel(/^Age/).fill("44");
  await form.getByLabel(/^Biological sex/).selectOption("Female");
  await form.getByLabel(/^Chief complaint/).fill("Ankle swelling");
  return form;
}
const admitted = (backend: Backend) =>
  backend.tables.patients.find((p) => p.last_name === "Achterberg");
const note = (backend: Backend) =>
  JSON.stringify(backend.writes.filter((w) => w.table === "clinical_notes"));

test("allergies nobody asked about are not recorded, in the form, the note and the row", async ({
  page,
  backend,
}) => {
  const form = await newPatient(page);
  const drugs = form.getByRole("group", { name: "Drug allergies" });
  await expect(drugs).toContainText("Not recorded");
  await expect(drugs).not.toContainText("NKDA");
  // The caption of a chip group is not a label: a click on it records nothing.
  const environment = form.getByRole("group", { name: /Environmental/ });
  await environment.getByText("Environmental and food allergies").click();
  await expect(environment.getByRole("checkbox", { checked: true })).toHaveCount(0);

  await form.getByRole("button", { name: /^Admit patient/ }).click();
  await expect.poll(() => admitted(backend)).toBeTruthy();
  expect(admitted(backend)!.allergies).toBeNull();
  await expect.poll(() => note(backend)).toContain("Allergies: Not recorded");
  expect(note(backend)).not.toContain("NKDA");
});

test("no known allergies is written only when the patient was asked", async ({ page, backend }) => {
  const form = await newPatient(page);
  await form.getByRole("checkbox", { name: /no known drug allergies/ }).check();
  await form.getByRole("button", { name: /^Admit patient/ }).click();
  await expect.poll(() => admitted(backend)?.allergies).toBe("NKDA");
});

test("a bed that is taken is not swapped for another one", async ({ page, backend }) => {
  const form = await newPatient(page);
  const room = form.getByPlaceholder("Any free bed");
  await room.fill("101-A");
  await form.getByRole("button", { name: /^Admit patient/ }).click();
  await expect(form.getByRole("alert")).toContainText("101-A is not free");
  expect(admitted(backend)).toBeUndefined();

  await form
    .getByRole("group", { name: "Choose a free bed" })
    .getByRole("button", { name: "105-B" })
    .click();
  await form.getByRole("button", { name: /^Admit patient/ }).click();
  await expect.poll(() => admitted(backend)?.room).toBe("105-B");
  const bed = backend.tables.bed_management.find((b) => b.id === "bed-0-105-B")!;
  expect(bed.current_patient_mrn).toBe(admitted(backend)!.mrn);
});

test("a missing answer is said beside the actions, and its field is where the typing goes on", async ({
  page,
  backend,
}) => {
  const form = await newPatient(page);
  await form.getByLabel(/^Biological sex/).selectOption("");
  await form.getByRole("button", { name: /^Admit patient/ }).click();
  await expect(form.getByRole("alert")).toContainText("Biological sex is required");
  await expect(form.getByLabel(/^Biological sex/)).toBeFocused();
  expect(admitted(backend)).toBeUndefined();
});

test("a severity and medicines nobody asked about are not recorded", async ({ page, backend }) => {
  const form = await newPatient(page);
  await form.getByRole("button", { name: "Add medicine" }).click();
  await form.getByRole("button", { name: "Remove this medicine" }).click();
  await form.getByRole("button", { name: /^Admit patient/ }).click();
  await expect.poll(() => admitted(backend)).toBeTruthy();
  expect(admitted(backend)!.hpi_severity).toBeNull();
  await expect.poll(() => note(backend)).toContain("Severity not recorded");
  expect(note(backend)).toContain("Current Meds: Not recorded");
});

test("a patient who is already on record is found before the registration", async ({ page }) => {
  await open(page, "/admissions-board?tab=admit");
  await page.getByLabel(/Find patient/).fill("oyelaran");
  await page.getByRole("button", { name: new RegExp(DIABETIC.mrn) }).click();
  await expect(page).toHaveURL(new RegExp(`/patient/${DIABETIC.mrn}`));
});

test("the beds that are free are offered, and the bed board hands over its bed", async ({
  page,
}) => {
  await open(page, "/admissions-board?tab=admit&bed=105-B");
  const bed = page.getByLabel("Room and bed");
  await expect(bed).toHaveValue("105-B");
  await expect(page.locator("#admit-open-beds option[value='105-B']")).toBeAttached();
  await expect(page.locator("#admit-open-beds option[value='101-A']")).toHaveCount(0);
});
