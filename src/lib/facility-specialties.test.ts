/**
 * Facility specialties: the data the ghost generator reads, the migration that installs it, and what the
 * dashboards show must agree. No network and no database: the migration is checked as text.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import data from "@/data/facility-specialties.json";
import { FACILITIES } from "@/lib/facility-context";
import { routeDepartment } from "@/lib/chief-complaints";
import {
  FACILITY_NAMES,
  FACILITY_SPECIALTIES,
  SPECIALTY_LABELS,
  caseMixByFacility,
  facilityOptionLabel,
  facilityShortLabel,
  facilitySpecialty,
} from "@/lib/facility-specialties";

const migration = readFileSync(
  new URL("../../supabase/migrations/20261207120000_facility_specialties.sql", import.meta.url),
  "utf8",
);
const conditionKeys = new Set(data.conditions.map((c) => c.key));

describe("facilities", () => {
  it("are exactly the five facilities the rest of the app knows, each with one specialty", () => {
    expect([...FACILITY_NAMES].sort()).toEqual([...FACILITIES].sort());
    expect(FACILITY_SPECIALTIES).toHaveLength(5);
    const keys = FACILITY_SPECIALTIES.map((f) => f.key);
    expect(new Set(keys).size).toBe(5); // one stream per facility
    for (const f of FACILITY_SPECIALTIES) {
      expect(SPECIALTY_LABELS[f.key]).toBeTruthy();
      expect(f.ownShare).toBeGreaterThan(0);
      expect(f.ownShare).toBeLessThanOrEqual(1);
    }
  });

  it("maps the agreed streams", () => {
    expect(facilitySpecialty("Memorial Hospital")?.key).toBe("ed_general");
    expect(facilitySpecialty("City General Infirmary")?.key).toBe("cardiology");
    expect(facilitySpecialty("St. Jude Medical Center")?.key).toBe("oncology");
    expect(facilitySpecialty("County Health Pavilion")?.key).toBe("pulm_critical");
    expect(facilitySpecialty("Srik Health Clinic")?.key).toBe("ortho_surgery");
    expect(facilitySpecialty("Nowhere")).toBeNull();
    expect(facilityOptionLabel("Memorial Hospital")).toBe(
      "Memorial Hospital · Emergency and general medicine",
    );
    expect(facilityOptionLabel("Nowhere")).toBe("Nowhere");
    // the header switcher uses a compact form so it fits beside Switch Role
    expect(facilityShortLabel("Srik Health Clinic")).toBe("Srik Health Clinic · Surgery / Ortho");
    expect(facilityShortLabel("Nowhere")).toBe("Nowhere");
    for (const f of FACILITY_NAMES) expect(facilityShortLabel(f).length).toBeLessThan(50);
  });
});

describe("case templates", () => {
  it("every specialty has templates, and the general stream is the baseline for all", () => {
    for (const s of data.specialties) {
      expect(data.templates.filter((t) => t.specialty === s.key).length).toBeGreaterThanOrEqual(12);
    }
  });

  it("are adults only, with sensible ages, known conditions and valid sex", () => {
    for (const t of data.templates) {
      expect(t.min_age, t.complaint).toBeGreaterThanOrEqual(18);
      expect(t.max_age, t.complaint).toBeGreaterThanOrEqual(t.min_age);
      expect(t.max_age, t.complaint).toBeLessThanOrEqual(120);
      expect([null, "male", "female"]).toContain(t.sex);
      for (const c of t.chronic) expect(conditionKeys.has(c), `${t.complaint}: ${c}`).toBe(true);
      expect(t.weight).toBeGreaterThan(0);
    }
  });

  it("route to the department each declares (Auto Doc picks its orders and templates by department)", () => {
    for (const t of data.templates) {
      expect(routeDepartment(t.complaint), t.complaint).toBe(t.department);
    }
  });

  it("complaints are unique within a specialty and printable ASCII", () => {
    const seen = new Set<string>();
    for (const t of data.templates) {
      const k = `${t.specialty}|${t.complaint}`;
      expect(seen.has(k), k).toBe(false);
      seen.add(k);
      expect(/^[\x20-\x7e]+$/.test(t.complaint), t.complaint).toBe(true);
    }
  });

  it("keep sex-specific cases consistent with the condition", () => {
    for (const t of data.templates) {
      if (t.chronic.includes("ca_prostate")) expect(t.sex, t.complaint).toBe("male");
      if (/breast/i.test(t.complaint)) expect(t.sex, t.complaint).toBe("female");
    }
  });
});

describe("conditions", () => {
  it("carry well-formed SNOMED CT, ICD-10-CM and RxNorm codes", () => {
    for (const c of data.conditions) {
      expect(/^\d{6,18}$/.test(c.snomed_code), c.key).toBe(true);
      expect(/^[A-Z]\d{2}(\.[A-Z0-9]{1,4})?$/.test(c.icd10_code), c.key).toBe(true);
      if (c.med) expect(/^\d+$/.test(c.med.rxcui), c.key).toBe(true);
    }
  });

  it("label SNOMED 38341003 by its real name, not 'Essential hypertension'", () => {
    // 38341003 is "Hypertensive disorder"; the old label made the sweep file requests for the wrong concept.
    const htn = data.conditions.find((c) => c.key === "htn");
    expect(htn?.snomed_code).toBe("38341003");
    expect(htn?.snomed_display).toBe("Hypertensive disorder");
  });
});

describe("migration (parity with the JSON, checked as text)", () => {
  it("installs every facility, condition and template, and keeps the old generator as a fallback", () => {
    for (const f of data.facilities) expect(migration).toContain(`'${f.facility}'`);
    for (const c of data.conditions) {
      expect(migration).toContain(`'${c.key}'`);
      expect(migration).toContain(`'${c.snomed_code}'`);
      expect(migration).toContain(`'${c.icd10_code}'`);
    }
    for (const t of data.templates) expect(migration, t.complaint).toContain(`'${t.complaint}'`);
    expect(migration).toContain("auto_admit_ghost_patient_legacy");
    expect(migration).toContain("ENABLE ROW LEVEL SECURITY");
  });
});

describe("routeDepartment", () => {
  it("sends a crash to trauma, not to skin ('crash' contains 'rash')", () => {
    expect(routeDepartment("Car crash on the highway, arm pain")).not.toBe("Dermatology");
    expect(routeDepartment("Car crash injury with multiple broken ribs")).toBe(
      "Orthopedic Surgery",
    );
  });
  it("still routes a rash to skin", () => {
    expect(routeDepartment("An itchy rash on both arms")).toBe("Dermatology");
    expect(routeDepartment("rash after new soap")).toBe("Dermatology");
  });
});

describe("caseMixByFacility", () => {
  it("counts departments per facility from the chief complaint, biggest first, and ignores strangers", () => {
    const mix = caseMixByFacility([
      {
        facility_name: "City General Infirmary",
        chief_complaint: "Palpitations and a racing heart since this morning",
      },
      {
        facility_name: "City General Infirmary",
        chief_complaint: "Crushing chest pain with sweating and nausea",
      },
      {
        facility_name: "City General Infirmary",
        chief_complaint: "Coughing up blood for two days",
      },
      { facility_name: "Unknown Place", chief_complaint: "Chest pain" },
      { facility_name: null, chief_complaint: "Chest pain" },
    ]);
    expect(mix.get("City General Infirmary")).toEqual([
      { department: "Cardiology", count: 2 },
      { department: "Pulmonology", count: 1 },
    ]);
    expect(mix.get("Memorial Hospital")).toEqual([]);
    expect(mix.has("Unknown Place")).toBe(false);
  });
});
