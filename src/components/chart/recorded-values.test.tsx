import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PatientRecord } from "./types";

const chart = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("./chart-context", () => ({ useChart: () => chart.value }));
vi.mock("@/components/chart/chart-context", () => ({ useChart: () => chart.value }));

import { AdministrativeView } from "./AdministrativeView";
import { readDraft, saveDraft } from "./discharge-draft";
import { EncounterView } from "./EncounterView";
import { patient } from "./logic/fixtures";

const text = (el: React.ReactElement) =>
  renderToStaticMarkup(el)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
const admin = (o: Partial<PatientRecord>) => text(<AdministrativeView patient={patient(o)} />);

describe("administrative details", () => {
  it("shows the patient's own insurance and contacts", () => {
    const t = admin({
      insurance_provider: "Cigna",
      insurance_policy_number: "POL-1",
      guarantor: "Self",
      primary_care_physician: "Dr. Example",
      emergency_contact_name: "Ann Example",
      emergency_contact_relationship: "Sibling",
      emergency_contact_phone: "555-0100",
    });
    for (const s of ["Cigna", "POL-1", "Self", "Dr. Example", "Ann Example, Sibling, 555-0100"])
      expect(t).toContain(s);
  });
  it("says Not recorded instead of a usual value", () => {
    const t = admin({ mrn: "MRN-123456", age: null, code_status: null, assigned_department: null });
    for (const label of [
      "Primary",
      "Policy #",
      "Guarantor",
      "PCP",
      "Age",
      "Code Status",
      "Service",
    ])
      expect(t).toContain(`${label} Not recorded`);
    expect(t).not.toMatch(/Blue Cross|BC123456|GRP|Full Code/);
  });
  it("invents nothing about triage", () => {
    chart.value = { patient: patient(), dischargedAt: null };
    const t = text(<EncounterView />);
    for (const label of ["Triage level", "Arrival mode", "Triage time"])
      expect(t).toContain(`${label} Not recorded`);
    expect(t).not.toMatch(/URGENT|Ambulance|SA Main ED/);
  });
});

describe("discharge draft", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
  });
  it("is kept per patient and removed when emptied", () => {
    saveDraft("A", "Stable");
    expect([readDraft("A"), readDraft("B")]).toEqual(["Stable", ""]);
    saveDraft("A", " ");
    expect(store.size).toBe(0);
  });
  it("is empty, not an error, when storage is blocked", () => {
    vi.stubGlobal("window", {});
    expect(readDraft("A")).toBe("");
    expect(() => saveDraft("A", "x")).not.toThrow();
  });
});
