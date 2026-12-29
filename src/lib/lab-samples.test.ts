import { describe, expect, it } from "vitest";
import { LAB_CATALOG } from "@/constants/clinical-catalog";
import { CLINICAL_SCENARIOS, scenarioLabTemplates } from "@/lib/clinical-scenarios";
import { LAB_LOINC } from "@/lib/lab-loinc-map";
import {
  canSimulate,
  labComponents,
  labSummary,
  releaseProblem,
  simulateLab,
  type LabValue,
} from "@/lib/lab-samples";

const ref = (test_type: string, loinc_code: string | null = null) => ({ test_type, loinc_code });
const every = [
  ...LAB_LOINC.map((l) => ref(l.display, l.code)),
  ...LAB_CATALOG.map((l) => ref(l.name)),
  ...scenarioLabTemplates().map((l) => ref(l.name, l.loinc)),
  ...CLINICAL_SCENARIOS.flatMap((s) => s.labs.map((l) => ref(l.name, l.loinc))),
];
const well = { diagnosis: "Observation", chief_complaint: "Check-up", sex: "female" };

describe("simulated lab results", () => {
  it("cover every test the queue can hold, or say they cannot", () => {
    const cannot = new Set<string>();
    for (const t of every) {
      const values = simulateLab(t, well);
      if (values) expect(releaseProblem(t, values), t.test_type).toBeNull();
      else cannot.add(t.test_type);
      expect(canSimulate(t), t.test_type).toBe(values !== null);
    }
    expect(
      [...cannot].every((n) => /culture/i.test(n)),
      [...cannot].join(", "),
    ).toBe(true);
    expect(cannot.size).toBeGreaterThan(0);
  });

  it("give every component of a panel", () => {
    expect(labComponents(ref("Complete Blood Count"))).toHaveLength(4);
    expect(simulateLab(ref("Basic Metabolic Panel"), well)).toHaveLength(8);
  });

  it("match whole words of the diagnosis", () => {
    const troponin = ref("Troponin I, high sensitivity", "89579-7");
    const flag = (diagnosis: string) =>
      simulateLab(troponin, { diagnosis, chief_complaint: null, sex: "male" })![0].flag;
    for (let i = 0; i < 20; i++) {
      expect(flag("Acute Ischemic Stroke")).toBe("NORMAL");
      expect(flag("Diabetic hyperglycemia")).toBe("NORMAL");
    }
  });
});

describe("releasing a result", () => {
  const crp: LabValue = {
    test: "C-Reactive Protein",
    value: "4.1",
    unit: "mg/L",
    range: "<10",
    flag: "NORMAL",
  };
  const test = ref("C-Reactive Protein", "1988-5");

  it("needs a value, a unit and a flag for every component", () => {
    expect(releaseProblem(test, [crp])).toBeNull();
    expect(releaseProblem(test, [])).toMatch(/no result/);
    expect(releaseProblem(test, null)).toMatch(/no result/);
    expect(releaseProblem(test, [{ ...crp, value: " " }])).toMatch(/no value/);
    expect(releaseProblem(test, [{ ...crp, unit: "" }])).toMatch(/no unit/);
    expect(releaseProblem(test, [{ ...crp, flag: "" as never }])).toMatch(/no flag/);
    expect(releaseProblem(ref("Complete Blood Count"), [{ ...crp, test: "WBC" }])).toMatch(
      /missing Hemoglobin, Hematocrit, Platelets/,
    );
  });

  it("is written on one line for the chart", () => {
    expect(labSummary([crp, { ...crp, test: "X", flag: "H" }])).toBe(
      "C-Reactive Protein: 4.1 mg/L | X: 4.1 mg/L [H]",
    );
  });
});
