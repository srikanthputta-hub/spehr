import { describe, expect, it } from "vitest";
import { blankLab, releaseProblem } from "@/lib/lab-samples";
import {
  enterValue,
  hasCritical,
  previousValue,
  resultComponents,
  resultLine,
} from "./lab-results";

const stored = (test_type: string, result_value: string | null, results_data: unknown = null) => ({
  test_type,
  result_value,
  results_data,
});

describe("the result of an order", () => {
  it("is read from its components, and from the text when there are none", () => {
    const [k] = resultComponents(
      stored("Potassium", null, [
        { test: "Potassium", value: 6.9, unit: "mmol/L", range: "3.5–5.1", flag: "CRITICAL" },
      ]),
      null,
    );
    expect(k).toMatchObject({ text: "6.9", unit: "mmol/L", ref: "3.5–5.1", flag: "critical-high" });
    const text = resultComponents(
      stored("Glucose", "Glucose: 188 mg/dL [H]  (Reference 70–110 mg/dL)\nSpecimen: Serum"),
      null,
    );
    expect(resultLine(text)).toBe("188 mg/dL H");
    expect(resultLine(resultComponents(stored("Glucose", null), null))).toBe("No result recorded");
  });

  it("of a panel names what is flagged and counts the rest", () => {
    const cbc = resultComponents(
      stored(
        "CBC",
        "WBC: 28.5 10*3/uL [CRITICAL] | Hemoglobin: 13.9 g/dL | Platelets: 210 10*3/uL",
      ),
      "male",
    );
    expect(hasCritical(cbc)).toBe(true);
    expect(resultLine(cbc)).toBe("WBC 28.5 10*3/uL CRITICAL; 2 others without a flag");
  });
});

describe("the previous value", () => {
  const at = (h: number) => `2026-12-21T${String(h).padStart(2, "0")}:00:00.000Z`;
  const row = (id: string, h: number, test: string, text: string) => ({
    id,
    resulted_at: at(h),
    created_at: at(h),
    ...stored(test, text),
  });
  const earlier = [
    row("a", 6, "WBC", "WBC: 9.1 10*3/uL"),
    row("b", 9, "CBC", "WBC: 12.0 10*3/uL [H] | Hemoglobin: 13.9 g/dL"),
    row("c", 12, "WBC", "WBC: 14.0 10*3/uL [H]"),
  ];

  it("is the latest one before the order, alone or in a panel", () => {
    expect(previousValue("WBC", { id: "x", resulted_at: null }, earlier, null)?.text).toBe("14.0");
    expect(previousValue("WBC", { id: "c", resulted_at: at(12) }, earlier, null)).toMatchObject({
      text: "12.0",
      at: at(9),
    });
    expect(previousValue("WBC", { id: "a", resulted_at: at(6) }, earlier, null)).toBeNull();
    expect(previousValue("Sodium", { id: "x", resulted_at: null }, earlier, null)).toBeNull();
  });
});

describe("a value entered by hand", () => {
  const test = { test_type: "Potassium", loinc_code: "2823-3" };
  const [blank] = blankLab(test, "male");

  it("is flagged by the range, and critical only when a person says so", () => {
    expect(enterValue(blank, "4.1", false).flag).toBe("NORMAL");
    expect(enterValue(blank, "3.0", false).flag).toBe("L");
    expect(enterValue(blank, "6.9", false).flag).toBe("H");
    expect(enterValue(blank, "6.9", true).flag).toBe("CRITICAL");
  });

  it("cannot be released while it is missing or not a number", () => {
    expect(releaseProblem(test, [blank])).toMatch(/no value/);
    expect(releaseProblem(test, [enterValue(blank, "high", true)])).toMatch(/no flag/);
    expect(releaseProblem(test, [enterValue(blank, "4.1", false)])).toBeNull();
  });

  it("is not offered for a culture, and uses the patient's own range", () => {
    expect(blankLab({ test_type: "Blood culture", loinc_code: "600-7" }, null)).toEqual([]);
    expect(blankLab({ test_type: "Hemoglobin" }, "female")[0].range).toBe("12.0–15.5");
  });
});
