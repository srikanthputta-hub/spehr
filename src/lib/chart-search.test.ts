import { describe, expect, it } from "vitest";
import { chartEntries, excerpt, searchChart, type ChartRows } from "@/lib/chart-search";

const rows: ChartRows = {
  patient: {
    chief_complaint: "Sudden onset right-sided weakness",
    diagnosis: "Acute Ischemic Stroke",
    allergies: "Penicillin (Hives)",
    environmental_allergies: null,
    past_medical_history: "Atrial fibrillation",
    past_surgical_history: null,
    family_history: null,
    current_medications: "Apixaban 5 mg",
    admission_time: "2026-12-22T09:00:00Z",
  },
  labs: [
    { id: "1", test_type: "Troponin I", result_value: "0.02 ng/mL [NORMAL]", created_at: null },
  ],
  meds: [
    {
      id: "2",
      medication_name: "Alteplase",
      drug_name: null,
      medication: null,
      dose: "63 mg",
      route: "IV",
      status: "Administered",
      administered_at: null,
      created_at: null,
    },
  ],
  notes: [
    {
      id: "3",
      note_type: "Progress Note",
      author_name: "Dr. Patel",
      content: "Within the thrombolysis window.",
      signed_at: null,
    },
  ],
  imaging: [
    {
      id: "4",
      exam_type: "CT Head",
      impression: "No hemorrhage",
      report_text: null,
      status: "Reported",
      resulted_at: null,
      ordered_at: null,
    },
  ],
};
const find = (q: string) => searchChart(chartEntries(rows), q).map((e) => [e.section, e.tab]);

describe("chart search", () => {
  it("finds results, notes, medications, problems, imaging and allergies", () => {
    expect(find("troponin")).toEqual([["Results", "diagnostics"]]);
    expect(find("THROMBOLYSIS")).toEqual([["Notes", "providernotes"]]);
    expect(find("alteplase")).toEqual([["Medications", "medications"]]);
    expect(find("stroke")).toEqual([["Problems", "history"]]);
    expect(find("hemorrhage")).toEqual([["Imaging", "diagnostics"]]);
    expect(find("penicillin")).toEqual([["Allergies", "history"]]);
  });

  it("needs every word, in any order", () => {
    expect(find("iv alteplase")).toHaveLength(1);
    expect(find("alteplase oral")).toHaveLength(0);
  });

  it("returns nothing for an empty query", () => {
    expect(find("   ")).toEqual([]);
  });

  it("cuts a long note around the word found", () => {
    const text = `${"filler ".repeat(40)}thrombolysis given ${"filler ".repeat(40)}`;
    const cut = excerpt(text, "thrombolysis");
    expect(cut).toContain("thrombolysis given");
    expect(cut.startsWith("…") && cut.endsWith("…")).toBe(true);
    expect(excerpt("short", "x")).toBe("short");
  });
});
