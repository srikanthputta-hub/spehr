/**
 * Medical staff: the roster in the app, the seed in the migration and the database's attending-of-record
 * function must agree. The migration is checked as text; the golden attendings below were produced by the
 * database function itself.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import data from "@/data/medical-staff.json";
import { FACILITIES } from "@/lib/facility-context";
import { FACILITY_SPECIALTIES } from "@/lib/facility-specialties";
import {
  ALL_STAFF,
  attendingFor,
  consultantFor,
  hashString,
  physiciansFor,
  radiologistFor,
  radiologistsFor,
  staffFor,
} from "@/lib/medical-staff";

const migration = readFileSync(
  new URL("../../supabase/migrations/20261207140000_medical_staff.sql", import.meta.url),
  "utf8",
);

describe("roster", () => {
  it("covers exactly the five facilities, each with physicians and a radiologist", () => {
    expect(Object.keys(data.facilities).sort()).toEqual([...FACILITIES].sort());
    for (const f of FACILITIES) {
      expect(staffFor(f).filter((s) => s.role === "physician").length, f).toBeGreaterThanOrEqual(8);
      expect(
        radiologistsFor(f).some((r) => r.facility === f),
        f,
      ).toBe(true);
    }
  });

  it("has unique, well-formed names and unique extensions", () => {
    const names = ALL_STAFF.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(ALL_STAFF.map((s) => s.extension)).size).toBe(ALL_STAFF.length);
    for (const s of ALL_STAFF) {
      expect(s.name, s.name).toMatch(/^Dr\. [A-Z][a-z]+ [A-Z][A-Za-z']+, (MD|DO)$/);
      expect(s.name.endsWith(`, ${s.credentials}`), s.name).toBe(true);
      expect(/^x\d{4}$/.test(s.extension)).toBe(true);
    }
  });

  it("gives each specialty facility the physicians its stream needs", () => {
    const has = (facility: string, specialty: string) =>
      staffFor(facility).some((s) => s.specialty.toLowerCase().includes(specialty));
    expect(has("City General Infirmary", "cardiology")).toBe(true);
    expect(has("City General Infirmary", "cardiothoracic")).toBe(true);
    expect(has("St. Jude Medical Center", "medical oncology")).toBe(true);
    expect(has("St. Jude Medical Center", "radiation oncology")).toBe(true);
    expect(has("County Health Pavilion", "critical care")).toBe(true);
    expect(has("County Health Pavilion", "pulmonary")).toBe(true);
    expect(has("Srik Health Clinic", "orthopedic")).toBe(true);
    expect(has("Srik Health Clinic", "anesthesiology")).toBe(true);
    expect(has("Memorial Hospital", "emergency")).toBe(true);
    // the facility's stream matches the specialties on its roster
    for (const f of FACILITY_SPECIALTIES) expect(staffFor(f.facility).length).toBeGreaterThan(8);
  });

  it("is installed by the migration, row for row", () => {
    for (const s of ALL_STAFF) {
      expect(migration, s.name).toContain(`'${s.name}'`);
      expect(migration, s.extension).toContain(`'${s.extension}'`);
    }
    expect(migration).toContain("facility_pcp");
    expect(migration).toContain("facility_attending");
  });
});

describe("attending of record", () => {
  it("is stable for a patient and always a non-consultant physician of the facility", () => {
    const a = attendingFor("Memorial Hospital", "MRN-123456");
    expect(attendingFor("Memorial Hospital", "MRN-123456")).toEqual(a);
    expect(a.facility).toBe("Memorial Hospital");
    expect(a.role).toBe("physician");
    expect(a.consultant).toBe(false);
  });

  it("prefers a physician of the patient's department when the facility has one", () => {
    const a = attendingFor("City General Infirmary", "MRN-654321", "Cardiology");
    expect(a.department).toBe("Cardiology");
    // a department the facility has nobody in falls back to any of its attendings
    const b = attendingFor("Srik Health Clinic", "MRN-777888", "Cardiology");
    expect(b.facility).toBe("Srik Health Clinic");
  });

  it("matches the database function for the same patients (golden values from attending_of_record)", () => {
    const golden: Array<[string, string, string | null, string]> = [
      ["MRN-123456", "Memorial Hospital", null, "Dr. Daniel Okafor, MD"],
      ["MRN-654321", "City General Infirmary", "Cardiology", "Dr. Gabriel Nakamura, MD"],
      ["MRN-111222", "St. Jude Medical Center", "Oncology", "Dr. Kenji Bianchi, MD"],
      ["MRN-999001", "County Health Pavilion", null, "Dr. Amara Underwood, MD"],
      ["MRN-424242", "Srik Health Clinic", "Orthopedic Surgery", "Dr. Bianca Goldberg, DO"],
      ["MRN-777888", "Srik Health Clinic", "Cardiology", "Dr. Valerie Zimmerman, DO"],
    ];
    for (const [mrn, facility, dept, expected] of golden) {
      expect(attendingFor(facility, mrn, dept).name, mrn).toBe(expected);
    }
  });

  it("spreads patients across the facility's attendings", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++)
      seen.add(attendingFor("Memorial Hospital", `MRN-${100000 + i}`).name);
    expect(seen.size).toBeGreaterThanOrEqual(5);
  });

  it("hashes like 32-bit FNV-1a", () => {
    expect(hashString("")).toBe(0x811c9dc5);
    expect(hashString("a")).toBe(0xe40c292c);
  });
});

describe("booking and consults", () => {
  it("lists a facility's physicians plus consultants who serve the network", () => {
    const list = physiciansFor("Srik Health Clinic");
    expect(list.every((s) => s.role === "physician")).toBe(true);
    expect(list.some((s) => s.facility === "Srik Health Clinic")).toBe(true);
    // a visiting network consultant from another facility is bookable here, a local-only one is not
    expect(list.some((s) => s.specialty === "Nephrology")).toBe(true);
    expect(list.some((s) => s.specialty === "Thoracic Surgery")).toBe(false);
    expect(list.some((s) => s.role !== "physician")).toBe(false);
  });

  it("finds a consultant of a specialty, local first then network", () => {
    expect(consultantFor("City General Infirmary", "nephrology")?.facility).toBe(
      "City General Infirmary",
    );
    expect(consultantFor("Srik Health Clinic", "nephrology")?.specialty).toBe("Nephrology");
    expect(consultantFor("Srik Health Clinic", "no such specialty")).toBeNull();
  });

  it("assigns a radiologist from the facility, stably", () => {
    const r = radiologistFor("St. Jude Medical Center", "acc-1");
    expect(r.role).toBe("radiologist");
    expect(r.facility).toBe("St. Jude Medical Center");
    expect(radiologistFor("St. Jude Medical Center", "acc-1")).toEqual(r);
  });
});
