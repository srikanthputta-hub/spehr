import { describe, expect, it } from "vitest";
import { allergyList } from "@/lib/allergies";
import { clinicalAlerts } from "@/lib/clinical-alert";
import {
  CLINICAL_SCENARIOS,
  differentialNote,
  GENERIC_CARE,
  isNilByMouth,
  scenarioForPatient,
} from "@/lib/clinical-scenarios";
import { billableIcd10List, BILLABLE_FOR_HEADER, toBillableIcd10 } from "@/lib/icd10-billable";
import { autoFillIntake, intakeFromPatientRow, intakeToSoap } from "@/lib/intake-record";
import { buildProblemList, type ConditionRow } from "@/lib/problem-list";
import { resultForSex, sampleForSex } from "@/lib/sex-specific-labs";
import {
  ageFromDob,
  dobForAge,
  familyHistoryItems,
  sexForFirstName,
  surgeryOptions,
} from "@/lib/synthetic-person";
import {
  lastVitals,
  vitalFlag,
  vitalsAt,
  vitalsTrend,
  type VitalKey,
  type VitalsReading,
} from "@/lib/vitals";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const patient = (over = {}) => ({
  mrn: "MRN-865793",
  chief_complaint: "Acute onset slurred speech and facial droop",
  diagnosis: "Acute Ischemic Stroke",
  admission_time: "2026-12-22T10:10:00Z",
  hr: 80,
  bp_systolic: 120,
  bp_diastolic: 80,
  spo2: 98,
  rr: null,
  temp: null,
  ...over,
});
const reading = (over: Partial<VitalsReading> = {}): VitalsReading => ({
  hr: 76,
  sys: 118,
  dia: 72,
  spo2: 98,
  rr: 16,
  tempF: 98.6,
  at: new Date(NOW).toISOString(),
  ...over,
});

describe("vital signs (B-004, B-005, B-028)", () => {
  it("gives every view the same reading for the same patient and time", () => {
    expect(vitalsAt(patient(), NOW)).toEqual(vitalsAt({ ...patient() }, NOW));
    expect(vitalsTrend(patient(), NOW).at(-1)).toEqual(vitalsAt(patient(), NOW));
  });

  it("never reads before admission, and says unknown instead of inventing a value", () => {
    expect(vitalsAt(null, NOW)).toBeNull();
    expect(vitalsAt(patient({ admission_time: "2026-12-22T13:00:00Z" }), NOW)).toBeNull();
    const cols = vitalsTrend(patient(), NOW);
    expect(cols[0].at).toBe("2026-12-22T10:10:00.000Z");
    for (const c of cols)
      expect(Date.parse(c.at)).toBeGreaterThanOrEqual(Date.parse("2026-12-22T10:10:00Z"));
    expect(cols).toHaveLength(3);
  });

  it("does not use the 80, 120/80, 98 column defaults as measurements", () => {
    for (let i = 0; i < 50; i++)
      expect(vitalsAt(patient(), NOW + i * 60_000)!.sys).toBeGreaterThan(150);
    const measured = vitalsAt(
      patient({ hr: 60, bp_systolic: 100, bp_diastolic: 60, rr: 14, temp: 98 }),
      NOW,
    )!;
    expect(Math.abs(measured.sys - 100)).toBeLessThanOrEqual(5);
  });

  it("stays near the baseline over a day", () => {
    const p = patient({ chief_complaint: "Unknown complaint", diagnosis: null });
    for (let t = 0; t < 24 * 60; t += 3) {
      const r = vitalsAt(p, NOW + t * 60_000)!;
      expect(r.sys).toBeLessThanOrEqual(129);
      expect(r.dia).toBeLessThanOrEqual(79);
      for (const k of ["hr", "bp", "spo2", "rr", "temp"] as VitalKey[])
        expect(vitalFlag(r, k), `${k} ${JSON.stringify(r)}`).toBe("normal");
    }
  });

  it("raises no vitals alert for a missing reading", () => {
    expect(clinicalAlerts({ complaint: "Back pain", diagnosis: null, vitals: null })).toEqual([]);
    expect(vitalFlag(null, "spo2")).toBeNull();
  });

  it("flags low oxygen as low and critical", () => {
    expect(vitalFlag(reading({ spo2: 93 }), "spo2")).toBe("low");
    expect(vitalFlag(reading({ spo2: 88 }), "spo2")).toBe("critical-low");
    expect(
      clinicalAlerts({ complaint: "x", diagnosis: null, vitals: reading({ spo2: 88 }) }),
    ).toEqual([{ label: "Hypoxia Alert", severity: "critical" }]);
  });

  it("flags blood pressure by inpatient limits, not by the outpatient stages", () => {
    const flag = (sys: number, dia: number) =>
      vitalFlag({ at: "", hr: 80, sys, dia, spo2: 98, rr: 16, tempF: 98.6 }, "bp");
    expect(flag(118, 76)).toBe("normal");
    expect(flag(138, 88)).toBe("normal");
    expect(flag(142, 85)).toBe("high");
    expect(flag(130, 94)).toBe("high");
    expect(flag(110, 55)).toBe("low");
    expect(flag(185, 100)).toBe("critical-high");
    expect(flag(150, 122)).toBe("critical-high");
    expect(flag(88, 60)).toBe("critical-low");
  });

  it("takes readings on the hour and keeps the last one, with its time, until the next", () => {
    const at = (t: string) => lastVitals(patient(), Date.parse(`2026-12-22T${t}Z`));
    expect(at("12:00:00")?.at).toBe("2026-12-22T12:00:00.000Z");
    expect(at("12:59:59")).toEqual(at("12:00:00"));
    expect(at("13:00:00")?.at).toBe("2026-12-22T13:00:00.000Z");
    // The first reading is taken at admission, 10:10.
    expect(at("10:09:00")).toBeNull();
    expect(at("10:40:00")?.at).toBe("2026-12-22T10:10:00.000Z");
    const now = Date.parse("2026-12-22T12:40:00Z");
    expect(vitalsTrend(patient(), now).map((r) => r.at.slice(11, 16))).toEqual([
      "10:10",
      "11:00",
      "12:00",
    ]);
    expect(vitalsTrend(patient(), now).at(-1)).toEqual(lastVitals(patient(), now));
  });
});

describe("care follows the diagnosis (B-006, B-007)", () => {
  it("gives every scenario a complete care profile", () => {
    for (const s of CLINICAL_SCENARIOS) {
      expect(s.care.differential.length, s.key).toBeGreaterThanOrEqual(3);
      expect(s.care.goals.length, s.key).toBeGreaterThanOrEqual(2);
      for (const l of [s.care.nursing, s.care.healthMaintenance])
        expect(l.length, s.key).toBeGreaterThanOrEqual(1);
      for (const t of [s.care.diet, s.care.activity, s.care.precautions])
        expect(t, s.key).toBeTruthy();
    }
  });

  it("keeps a stroke patient nil by mouth with neuro checks and no sepsis text", () => {
    const care = scenarioForPatient(patient())!.care;
    expect(isNilByMouth(care)).toBe(true);
    expect(care.diet).toMatch(/swallow screen/);
    expect(care.nursing.join(" ")).toMatch(/Neuro checks/);
    expect(JSON.stringify(care)).not.toMatch(/infectious source|blood culture/i);
  });

  it("names aortic dissection only where it belongs", () => {
    const note = (cc: string) => differentialNote({ chief_complaint: cc });
    expect(note("Severe chest pain for the last two hours")).toMatch(/Aortic dissection/);
    for (const s of CLINICAL_SCENARIOS.filter((x) => x.key !== "acs"))
      expect(note(s.complaints[0]), s.key).not.toMatch(/dissection/i);
    expect(note("Rectal bleeding with a known colon tumor")).toMatch(/colon tumor/);
  });

  it("names no diagnosis when the presentation is unknown", () => {
    expect(scenarioForPatient({ chief_complaint: "Feels odd" })).toBeNull();
    expect(differentialNote({ chief_complaint: "Feels odd" })).toMatch(
      /no differential is on file/,
    );
    expect(GENERIC_CARE.differential).toEqual([]);
  });

  it("matches recalled and manually typed presentations", () => {
    expect(
      scenarioForPatient({
        chief_complaint: "Post-discharge follow-up for Sudden onset right-sided weakness",
      })?.key,
    ).toBe("stroke");
    expect(scenarioForPatient({ chief_complaint: "possible CVA" })?.key).toBe("stroke");
  });
});

describe("allergies (B-012)", () => {
  it("never says NKDA when a latex or food allergy is recorded", () => {
    const p = { allergies: "NKDA", environmental_allergies: "Latex, Shellfish" };
    expect(allergyList(p).map((a) => a.type)).toEqual(["Latex", "Food"]);
  });
});

describe("problem list (B-013)", () => {
  const cond = (display_text: string, over: Partial<ConditionRow> = {}): ConditionRow => ({
    display_text,
    category: "medical-history",
    clinical_status: "active",
    snomed_code: null,
    snomed_display: null,
    icd10_code: null,
    source_section: "pmh",
    ...over,
  });
  it("has the working diagnosis and active conditions, without complaint fragments", () => {
    const list = buildProblemList(
      { ...patient(), past_medical_history: "Hypertension, Atrial Fibrillation" },
      [
        cond("Hypertension", { snomed_code: "38341003", icd10_code: "I10" }),
        cond("dull pain", { category: "encounter-diagnosis", source_section: "chief_complaint" }),
        cond("Old asthma", { clinical_status: "resolved" }),
      ],
    );
    expect(list.map((p) => p.name)).toEqual([
      "Acute Ischemic Stroke",
      "Hypertension",
      "Atrial Fibrillation",
    ]);
    expect(list[0]).toMatchObject({ kind: "Working diagnosis", icd10: "I63.9" });
  });
  it("keeps the recorded diagnosis instead of a neighbouring one with another code", () => {
    const [first] = buildProblemList(
      {
        ...patient({
          chief_complaint: "Blood sugar over 400",
          diagnosis: "Type 2 Diabetes Mellitus with Hyperglycemia",
        }),
        icd10_codes: ["E11.65"],
        snomed_codes: ["368581000119106"],
      },
      [],
    );
    expect(first).toMatchObject({
      name: "Type 2 Diabetes Mellitus with Hyperglycemia",
      icd10: "E11.65",
      snomed: "368581000119106",
    });
  });
  it("names the condition of the presentation when there is no diagnosis yet", () => {
    expect(buildProblemList(patient({ diagnosis: null }), [])[0]).toMatchObject({
      name: "Acute Ischemic Stroke",
      icd10: "I63.9",
    });
  });
});

describe("identity and history (B-014, B-034, B-035)", () => {
  it("auto-fill is coherent", () => {
    for (let i = 0; i < 300; i++) {
      const r = autoFillIntake();
      expect(sexForFirstName(r.firstName)).toBe(r.sex);
      expect(ageFromDob(r.dob)).toBe(r.age);
      if (/bypass/.test(r.priorSurgeries)) expect(r.age).toBeGreaterThanOrEqual(55);
      expect(r.occupation === "Retired").toBe(r.age >= 67);
    }
  });
  it("auto-fill respects what was typed", () => {
    expect(autoFillIntake({ firstName: "John" }).sex).toBe("Male");
    expect(sexForFirstName(autoFillIntake({ sex: "Female" }).firstName)).toBe("Female");
    const r = autoFillIntake({ dob: "1990-06-01" });
    expect([r.dob, r.age]).toEqual(["1990-06-01", ageFromDob("1990-06-01")]);
  });
  it("spreads birthdays over the year at the right age, leap day included", () => {
    for (const day of ["2026-12-22", "2028-02-29", "2027-01-01"]) {
      const today = new Date(`${day}T12:00:00Z`);
      const days = new Set<string>();
      for (let i = 0; i < 400; i++) {
        const dob = dobForAge(i % 100, `MRN-${i}`, today);
        expect(ageFromDob(dob, today)).toBe(i % 100);
        days.add(dob.slice(5));
      }
      expect(days.size).toBeGreaterThan(200);
    }
  });
  it("gives no bypass operation to a 34-year-old and no removed organ to its own presentation", () => {
    expect(surgeryOptions({ age: 34, chronic: ["Coronary Artery Disease"] }).join()).not.toMatch(
      /bypass/,
    );
    expect(
      surgeryOptions({
        age: 40,
        chronic: [],
        complaint: "Suspected appendicitis with fever and nausea",
      }).join(),
    ).not.toMatch(/Append/);
  });
  it("drops the random label of older family histories", () => {
    expect(
      familyHistoryItems("Mental Illness. Father deceased age 68 — MI. Mother alive, HTN."),
    ).toEqual(["Father deceased age 68 — MI", "Mother alive, HTN"]);
  });
  it("builds the case history from the patient's own record", () => {
    const r = intakeFromPatientRow({
      mrn: "M",
      first_name: "Ana",
      gender: "female",
      dob: "1980-02-03",
      age: 46,
      allergies: "NKDA",
      environmental_allergies: "Latex",
    });
    expect(r).toMatchObject({
      sex: "Female",
      dob: "1980-02-03",
      drugAllergies: [],
      envAllergies: ["Latex"],
    });
  });
  it("writes NKDA in the admission note only when it was recorded", () => {
    const note = (allergies: string | null) =>
      intakeToSoap(intakeFromPatientRow({ mrn: "M", allergies }));
    expect(note("NKDA")).toContain("Allergies: NKDA");
    expect(note(null)).toContain("Allergies: Not recorded");
  });
});

describe("hemoglobin range by sex (B-035)", () => {
  const hgb = { loinc: "718-7", name: "Hemoglobin", ref: "12.0–17.0" };
  it("uses 13.5–17.5 for men and 12.0–15.5 for women", () => {
    expect(sampleForSex(hgb, { value: 13, flag: "N" }, "male")).toMatchObject({
      flag: "N",
      ref: "13.5–17.5",
    });
    expect(sampleForSex(hgb, { value: 11.8, flag: "L" }, "female")).toEqual({
      value: 11.8,
      flag: "L",
      ref: "12.0–15.5",
    });
    expect(sampleForSex({ name: "WBC", ref: "4–11" }, { value: 9, flag: "N" }, "male").ref).toBe(
      "4–11",
    );
    expect(sampleForSex(hgb, { value: 13, flag: "N" }, null).ref).toBe("12.0–17.0");
  });
  it("shows an older stored result against the patient's range", () => {
    const old = "Hemoglobin: 13.0 g/dL [NORMAL]  (Reference 12.0–17.0 g/dL)";
    expect(resultForSex("Hemoglobin", old, "male")).toBe(
      "Hemoglobin: 13.0 g/dL [LOW]  (Reference 13.5–17.5 g/dL)",
    );
    expect(resultForSex("Hemoglobin", old, "female")).toBe(
      "Hemoglobin: 13.0 g/dL [NORMAL]  (Reference 12.0–15.5 g/dL)",
    );
    expect(resultForSex("Hemoglobin A1c", "6.0", "male")).toBe("6.0");
  });
});

describe("billable ICD-10-CM codes (B-015)", () => {
  it("replaces headers and drops incomplete codes", () => {
    expect(["M54.5", "M25.5", "E10.1", "E11.1", "W19"].map(toBillableIcd10)).toEqual([
      "M54.50",
      "M25.50",
      "E10.10",
      "E11.10",
      "W19.XXXA",
    ]);
    expect(billableIcd10List(["A41.9", "R65.2", "R65.20", "S06.2X"])).toEqual(["A41.9", "R65.20"]);
  });
  it("maps only to codes that are themselves complete", () => {
    for (const v of Object.values(BILLABLE_FOR_HEADER)) expect(toBillableIcd10(v)).toBe(v);
  });
  it("every scenario code is billable", () => {
    for (const s of CLINICAL_SCENARIOS) expect(toBillableIcd10(s.icd10), s.key).toBe(s.icd10);
  });
});
