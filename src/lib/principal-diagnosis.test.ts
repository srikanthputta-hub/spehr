import { describe, expect, it } from "vitest";
import { templateForDepartment } from "./auto-doc-catalog";
import { DEPARTMENTS } from "./chief-complaints";
import { CLINICAL_SCENARIOS } from "./clinical-scenarios";
import { toBillableIcd10 } from "./icd10-billable";
import {
  COMPLAINT_SYMPTOMS,
  DIAGNOSIS_CODES,
  principalDiagnosis,
  symptomForComplaint,
  type PrincipalCondition,
} from "./principal-diagnosis";

const cond = (icd10_code: string, category = "encounter-diagnosis", rest = {}) =>
  ({
    icd10_code,
    icd10_display: `title of ${icd10_code}`,
    category,
    clinical_status: "active",
    ...rest,
  }) as PrincipalCondition;
const code = (...args: Parameters<typeof principalDiagnosis>) => principalDiagnosis(...args).code;

describe("code tables", () => {
  it("holds only complete billable codes that may be a principal diagnosis", () => {
    for (const { code, display } of [...DIAGNOSIS_CODES.values(), ...COMPLAINT_SYMPTOMS]) {
      expect(toBillableIcd10(code), code).toBe(code);
      expect(code).toMatch(/^[A-Z]\d[0-9A-Z](\.[0-9A-Z]{1,4})?$/);
      expect(code).not.toMatch(/^(R69|R65|[V-Y])/);
      expect(display, code).toBeTruthy();
    }
  });

  it("codes every scenario and department template by name, with an ICD-10-CM title", () => {
    const templates = DEPARTMENTS.map((d) => templateForDepartment(d));
    const rows = [
      ...templates.map((t) => [t.condition, t.icd10Seed]),
      ...CLINICAL_SCENARIOS.map((s) => [s.condition, s.icd10]),
    ];
    for (const [diagnosis, icd10] of rows) {
      const got = principalDiagnosis({ diagnosis }, []);
      expect(got.code, diagnosis).toBe(icd10);
      if (icd10 === "R69") continue;
      expect(got.source).toBe("diagnosis");
      // An untitled code would show the scenario name instead.
      const sameAsName = got.display.toLowerCase() === diagnosis.toLowerCase();
      expect(!sameAsName || ["N10", "K81.0", "I16.0"].includes(icd10), diagnosis).toBe(true);
    }
  });

  it.each([
    ["Severe chest pain for the last two hours", "R07.9"],
    ["Worsening dyspnea on exertion over the past week", "R06.00"],
    ["Shortness of breath since yesterday evening", "R06.02"],
    ["Severe abdominal pain, started this morning", "R10.9"],
    ["Persistent fever and productive cough for 4 days", "R50.9"],
    ["Sudden onset right-sided weakness", "R53.1"],
    ["Headache since this morning", "R51.9"],
    ["Fainting spell at work, now feeling very tired", "R55"],
    ["Nausea and fatigue during cancer treatment", "R11.0"],
    ["Sharp lower back pain after a fall this afternoon", "M54.50"],
    ["Dizziness when standing", "R42"],
    ["Post-discharge follow-up for Burning with urination and flank pain since yesterday", "R30.0"],
    ["Fell on ice and broke my wrist", "S69.90XA"],
    ["Fall at home", "T14.90XA"],
  ])("codes the complaint %s to %s", (complaint, expected) => {
    expect(symptomForComplaint(complaint)?.code).toBe(expected);
  });

  it("finds a symptom in every complaint the simulator uses", () => {
    for (const c of CLINICAL_SCENARIOS.flatMap((s) => s.complaints))
      expect(symptomForComplaint(c), c).not.toBeNull();
  });
});

describe("order of precedence", () => {
  const complaint = "Chest tightness when walking, easing with rest";

  it("puts the documented diagnosis first", () => {
    const p = { diagnosis: " acute  Coronary Syndrome ", chief_complaint: complaint };
    expect(principalDiagnosis(p, [cond("R69"), cond("I63.9")])).toEqual({
      code: "I24.9",
      display: "Acute ischemic heart disease, unspecified",
      source: "diagnosis",
    });
  });

  it("uses the chart's coded working diagnosis when it has no known name", () => {
    expect(code({ icd10_codes: ["N10", "I10"], chief_complaint: complaint }, [])).toBe("N10");
    expect(code({ icd10_codes: ["R69", "R53.83"], chief_complaint: complaint }, [])).toBe("R07.9");
  });

  it("then a disease or injury recorded for this encounter, not a chronic one", () => {
    const rows = [cond("I10", "problem-list-item"), cond("R52"), cond("K37"), cond("A41.9")];
    expect(code({ chief_complaint: complaint }, rows)).toBe("K37");
  });

  it("then the complaint, ahead of recorded symptoms and chronic conditions", () => {
    const rows = [cond("R69"), cond("I10", "medical-history"), cond("M79.602"), cond("T14.90XA")];
    expect(principalDiagnosis({ chief_complaint: complaint }, rows)).toMatchObject({
      code: "R07.9",
      source: "complaint",
    });
  });

  it("then a recorded symptom, then a chronic condition, then R69", () => {
    const p = { chief_complaint: "Feeling unwell" };
    const chronic = cond("I10", "problem-list-item");
    expect(code(p, [chronic, cond("R06.0")])).toBe("R06.00");
    expect(principalDiagnosis(p, [chronic, cond("R69")])).toMatchObject({
      code: "I10",
      source: "chronic",
    });
    expect(code(p, [cond("R69")])).toBe("R69");
    expect(code({}, [])).toBe("R69");
  });

  it("skips resolved conditions, external causes and septic shock", () => {
    const p = { chief_complaint: "Feeling unwell" };
    const rows = [
      cond("K37", undefined, { clinical_status: "resolved" }),
      cond("W19.XXXA"),
      cond("R65.21"),
    ];
    expect(code(p, rows)).toBe("R69");
  });
});
