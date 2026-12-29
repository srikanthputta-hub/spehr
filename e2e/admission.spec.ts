import { expect, test, type Page } from "./fixtures";
import { open } from "./helpers";
import type { Backend } from "./mock/backend";

/** The admission form with everything it requires, for a patient nobody asked about allergies. */
async function newPatient(page: Page) {
  await open(page, "/admissions-board?tab=admit");
  const form = page.getByRole("dialog");
  await form.getByLabel(/^First Name/).fill("Rosalind");
  await form.getByLabel(/^Last Name/).fill("Achterberg");
  await form.getByLabel(/^Age/).fill("44");
  await form.getByLabel(/^Biological Sex/).selectOption("Female");
  await form.getByPlaceholder(/Severe chest pain/).fill("Ankle swelling");
  return form;
}
const section = (form: ReturnType<Page["getByRole"]>, name: RegExp) =>
  form.getByRole("button", { name });
const admitted = (backend: Backend) =>
  backend.tables.patients.find((p) => p.last_name === "Achterberg");
const note = (backend: Backend) =>
  JSON.stringify(backend.writes.filter((w) => w.table === "clinical_notes"));

test("allergies nobody asked about are not recorded, in the form, the note and the row", async ({
  page,
  backend,
}) => {
  const form = await newPatient(page);
  await section(form, /Allergies/).click();
  const drugs = form.getByRole("group", { name: /Drug Allergies/ });
  await expect(drugs).toContainText("Not recorded");
  await expect(drugs).not.toContainText("NKDA");
  // The caption of a chip group is not a label: a click on it records nothing.
  const environment = form.getByRole("group", { name: /Environmental/ });
  await environment.getByText("Environmental / Food Allergies").click();
  await expect(environment.getByRole("button", { pressed: true })).toHaveCount(0);

  await form.getByRole("button", { name: /^Admit Patient/ }).click();
  await expect.poll(() => admitted(backend)).toBeTruthy();
  expect(admitted(backend)!.allergies).toBeNull();
  await expect.poll(() => note(backend)).toContain("Allergies: Not recorded");
  expect(note(backend)).not.toContain("NKDA");
});

test("no known allergies is written only when the patient was asked", async ({ page, backend }) => {
  const form = await newPatient(page);
  await section(form, /Allergies/).click();
  await form.getByRole("checkbox", { name: /no known drug allergies/ }).check();
  await form.getByRole("button", { name: /^Admit Patient/ }).click();
  await expect.poll(() => admitted(backend)?.allergies).toBe("NKDA");
});

test("a bed that is taken is not swapped for another one", async ({ page, backend }) => {
  const form = await newPatient(page);
  const room = form.getByPlaceholder("Any free bed");
  await room.fill("101-A");
  await form.getByRole("button", { name: /^Admit Patient/ }).click();
  await expect(form.getByRole("alert")).toContainText("101-A is not free");
  expect(admitted(backend)).toBeUndefined();

  await form
    .getByRole("group", { name: "Choose a free bed" })
    .getByRole("button", { name: "105-B" })
    .click();
  await form.getByRole("button", { name: /^Admit Patient/ }).click();
  await expect.poll(() => admitted(backend)?.room).toBe("105-B");
  const bed = backend.tables.bed_management.find((b) => b.id === "bed-0-105-B")!;
  expect(bed.current_patient_mrn).toBe(admitted(backend)!.mrn);
});
