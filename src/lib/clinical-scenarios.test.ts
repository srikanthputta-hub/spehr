/**
 * The clinical scenario library: every scenario is complete and clinically coherent, every complaint it claims
 * exists, and a patient is worked up for their diagnosis rather than their department.
 */
import { describe, expect, it } from "vitest";
import facilityData from "@/data/facility-specialties.json";
import {
  templateForDepartment,
  templateForPresentation,
  findLabTemplateByName,
} from "@/lib/auto-doc-catalog";
import {
  CLINICAL_SCENARIOS,
  SCENARIO_EXAMS,
  scenarioForComplaint,
  templateForComplaint,
} from "@/lib/clinical-scenarios";

/** The presenting complaints the facility generator can admit (the legacy generator keeps the department templates). */
const complaintTexts = new Set(facilityData.templates.map((t) => t.complaint));

describe("clinical scenario data", () => {
  it("has unique keys and no complaint claimed twice", () => {
    expect(new Set(CLINICAL_SCENARIOS.map((s) => s.key)).size).toBe(CLINICAL_SCENARIOS.length);
    const all = CLINICAL_SCENARIOS.flatMap((s) => s.complaints);
    expect(new Set(all).size).toBe(all.length);
  });

  it("only claims complaints that exist", () => {
    for (const s of CLINICAL_SCENARIOS)
      for (const c of s.complaints) expect(complaintTexts.has(c), `${s.key}: ${c}`).toBe(true);
  });

  it("covers all but a known few complaints", () => {
    const uncovered = [...complaintTexts].filter((c) => !scenarioForComplaint(c));
    expect(uncovered.length).toBeLessThanOrEqual(2);
  });

  it("gives every scenario a complete clinical picture", () => {
    for (const s of CLINICAL_SCENARIOS) {
      expect(s.snomed, s.key).toMatch(/^\d{6,18}$/);
      expect(s.icd10, s.key).toMatch(/^[A-Z]\d{2}(\.[0-9A-Z]{1,4})?$/);
      expect(s.condition.length, s.key).toBeGreaterThan(5);
      for (const f of [s.hpi, s.assessment, s.plan, s.discharge])
        expect(f.length, s.key).toBeGreaterThan(40);
      expect(s.meds.length, s.key).toBeGreaterThanOrEqual(1);
      // A sprain is worked up with imaging, not blood tests: every scenario orders something diagnostic.
      expect(s.labs.length + s.imaging.length, s.key).toBeGreaterThanOrEqual(1);
      expect(s.labs.length, s.key).toBeLessThanOrEqual(6);
      for (const m of s.meds) {
        expect(m.rxnorm, `${s.key} ${m.name}`).toMatch(/^\d+$/);
        for (const f of [m.name, m.dose, m.route, m.frequency])
          expect(f, `${s.key} ${m.name}`).toBeTruthy();
      }
      for (const l of s.labs) {
        expect(l.loinc, `${s.key} ${l.name}`).toMatch(/^\d+-\d$/);
        expect(l.hi, `${s.key} ${l.name}`).toBeGreaterThan(l.lo);
        expect(l.abnormal[1], `${s.key} ${l.name}`).toBeGreaterThanOrEqual(l.abnormal[0]);
        expect(l.abnormalChance).toBeGreaterThanOrEqual(0);
        expect(l.abnormalChance).toBeLessThanOrEqual(1);
      }
    }
  });

  it("orders only known exams and each read set sums to one", () => {
    for (const s of CLINICAL_SCENARIOS) {
      for (const i of s.imaging) {
        expect(SCENARIO_EXAMS[i.exam], `${s.key}: ${i.exam}`).toBeTruthy();
        const total = i.outcomes.reduce((a, o) => a + o.p, 0);
        expect(Math.abs(total - 1), `${s.key} ${i.exam}`).toBeLessThan(0.001);
        for (const o of i.outcomes) {
          expect(o.findings.length).toBeGreaterThan(20);
          expect(o.impression.length).toBeGreaterThan(10);
        }
      }
    }
  });

  it("keeps the exam codes the existing app and billing already key on", () => {
    expect(SCENARIO_EXAMS["Chest X-ray"].snomed).toBe("399208008");
    expect(SCENARIO_EXAMS["CT Head"].snomed).toBe("169069000");
    expect(SCENARIO_EXAMS["CT Chest"].snomed).toBe("169070004");
    expect(SCENARIO_EXAMS["CT Abdomen/Pelvis"].snomed).toBe("169071000");
  });
});

describe("template selection", () => {
  it("works a pulmonary embolus up as one", () => {
    const s = CLINICAL_SCENARIOS.find((x) => x.key === "pe")!;
    const tpl = templateForPresentation(s.complaints[0], "Pulmonology");
    expect(tpl.condition).toBe(s.condition);
    expect(tpl.labs.map((l) => l.name)).toContain("D-dimer");
    expect(tpl.imaging?.[0].examType).toBe("CT Angiography Chest");
    expect(tpl.meds.map((m) => m.name).join(" ")).toMatch(/Heparin|Enoxaparin|Apixaban/);
  });

  it("falls back to the department template when no scenario exists", () => {
    expect(templateForComplaint("Coughing up blood for two days")).toBeNull();
    expect(templateForPresentation("Coughing up blood for two days", "Pulmonology")).toEqual(
      templateForDepartment("Pulmonology"),
    );
    expect(templateForPresentation(null, "Cardiology")).toEqual(
      templateForDepartment("Cardiology"),
    );
  });

  it("matches complaints regardless of case and spacing", () => {
    const c = CLINICAL_SCENARIOS[0].complaints[0];
    expect(scenarioForComplaint(`  ${c.toUpperCase()}  `)?.key).toBe(CLINICAL_SCENARIOS[0].key);
  });

  it("generates results that carry a consistent flag", () => {
    for (const s of CLINICAL_SCENARIOS) {
      const tpl = templateForComplaint(s.complaints[0])!;
      tpl.labs.forEach((lab, i) => {
        const def = s.labs[i];
        for (let n = 0; n < 40; n++) {
          const { value, flag } = lab.gen();
          if (flag === "N")
            expect(value >= def.lo && value <= def.hi, `${s.key} ${def.name} ${value}`).toBe(true);
          if (flag === "L") expect(value).toBeLessThan(def.lo + 1e-9);
          if (flag === "H") expect(value).toBeGreaterThan(def.hi - 1e-9);
          if (flag === "C")
            expect(
              (def.criticalHigh != null && value >= def.criticalHigh) ||
                (def.criticalLow != null && value <= def.criticalLow),
            ).toBe(true);
        }
      });
    }
  });

  it("can find a scenario-only lab by name", () => {
    expect(findLabTemplateByName("D-dimer")?.loinc).toBe("48065-7");
    expect(findLabTemplateByName("Synovial Fluid WBC")?.loinc).toBe("26469-7");
  });
});
