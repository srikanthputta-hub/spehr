import { describe, expect, it } from "vitest";
import { MODULES } from "./nav-config";
import {
  dobFilter,
  dobMatches,
  pagesFirst,
  patientQueries,
  rankModules,
  rankPatients,
  takeDob,
  type PatientHit,
} from "./palette-search";

const patient = (mrn: string, name: string, o: Partial<PatientHit> = {}): PatientHit => ({
  mrn: `MRN-${mrn}`,
  first_name: name.split(" ")[0],
  last_name: name.split(" ")[1],
  dob: "1951-12-15",
  age: 75,
  gender: "male",
  diagnosis: null,
  chief_complaint: null,
  room: null,
  facility_name: "Memorial Hospital",
  status: "Admitted",
  ...o,
});
const names = (hits: PatientHit[], q: string, ctx = {}) =>
  rankPatients(hits, q, ctx).map((p) => `${p.first_name} ${p.last_name}`);

describe("patient ranking", () => {
  it("puts a patient named Lee above diagnoses that only contain the letters", () => {
    const hits = [
      patient("100001", "Ann Moss", { diagnosis: "Upper GI Bleeding" }),
      patient("100002", "Kim Lee", { status: "Discharged" }),
      patient("100003", "Leela Shah"),
    ];
    expect(names(hits, "lee")).toEqual(["Kim Lee", "Leela Shah", "Ann Moss"]);
  });

  it("puts an exact MRN first, with or without its prefix", () => {
    const hits = [patient("800477", "Zoe Last"), patient("100800", "Ada First")];
    expect(names(hits, "800477")).toEqual(["Zoe Last"]);
    expect(names(hits, "mrn-800477")).toEqual(["Zoe Last"]);
    expect(names(hits, "800")[0]).toBe("Zoe Last");
  });

  it("needs every word to match, in any order", () => {
    const hits = [patient("1", "John Smith"), patient("2", "John Doe")];
    expect(names(hits, "smith john")).toEqual(["John Smith"]);
    expect(names(hits, "smith jane")).toEqual([]);
  });

  it("finds a diagnosis and prefers the current facility, then admitted patients", () => {
    const dx = { diagnosis: "Acute Ischemic Stroke" };
    const hits = [
      patient("1", "Al Gone", { ...dx, status: "Discharged" }),
      patient("2", "Bo Away", { ...dx, facility_name: "Srik Health Clinic" }),
      patient("3", "Cy Here", dx),
    ];
    expect(names(hits, "stroke", { facility: "Memorial Hospital" })).toEqual([
      "Cy Here",
      "Bo Away",
      "Al Gone",
    ]);
  });

  it("narrows a name by date of birth", () => {
    const hits = [patient("1", "Al Ray"), patient("2", "Bo Ray", { dob: "1968-03-04" })];
    expect(names(hits, "ray 4 Mar 1968")).toEqual(["Bo Ray"]);
    expect(names(hits, "ray 1951")).toEqual(["Al Ray"]);
  });

  it("lists a patient returned by both queries once, and at most eight", () => {
    expect(names([patient("1", "Al Ray"), patient("1", "Al Ray")], "ray")).toHaveLength(1);
    const many = Array.from({ length: 20 }, (_, i) => patient(String(i), "Al Ray"));
    expect(rankPatients(many, "ray")).toHaveLength(8);
  });
});

describe("date of birth fragments", () => {
  it.each([
    ["1951", "and(dob.gte.1951-01-01,dob.lte.1951-12-31)"],
    ["1951-1", "and(dob.gte.1951-01-01,dob.lte.1951-12-31)"],
    ["1952-02", "and(dob.gte.1952-02-01,dob.lte.1952-02-29)"],
    ["Dec 1951", "and(dob.gte.1951-12-01,dob.lte.1951-12-31)"],
    ["1951-12-15", "dob.in.(1951-12-15)"],
    ["15 Dec 1951", "dob.in.(1951-12-15)"],
    ["December 15, 1951", "dob.in.(1951-12-15)"],
    ["12/15/1951", "dob.in.(1951-12-15)"],
    ["03/04/1951", "dob.in.(1951-03-04,1951-04-03)"],
  ])("%s", (typed, filter) => {
    expect(dobFilter(takeDob(typed, 2026).dob!, 2026)).toBe(filter);
  });

  it("asks for a day without a year in every year that has it", () => {
    const f = dobFilter(takeDob("29 Feb", 2026).dob!, 2026);
    expect(f).toContain("1952-02-29");
    expect(f).not.toContain("1951-02-29");
    expect(f).not.toContain("1900-02-29");
    expect(dobMatches("1951-12-15", takeDob("12/15", 2026).dob!)).toBe(true);
  });

  it("does not read impossible dates or MRNs as dates", () => {
    expect(takeDob("1951-13-40", 2026).dob).toBeNull();
    expect(takeDob("31 Feb 1951", 2026).dob?.days).toBeUndefined();
    expect(takeDob("800477", 2026).dob).toBeNull();
    expect(takeDob("may", 2026).dob).toBeNull();
  });
});

describe("patientQueries", () => {
  it("asks nothing until there is something to search for", () => {
    expect(patientQueries("")).toBeNull();
    expect(patientQueries("a")).toBeNull();
  });

  it("keeps names apart from diagnoses, one condition per word", () => {
    const q = patientQueries("smith stroke")!;
    expect(q.identity).toHaveLength(2);
    expect(q.identity.join()).not.toContain("diagnosis");
    expect(q.clinical[1]).toContain("diagnosis.ilike.%stroke%");
  });

  it("lets four digits be a birth year or part of an MRN", () => {
    const [f] = patientQueries("1951")!.identity;
    expect(f).toContain("mrn.ilike.%1951%");
    expect(f).toContain("and(dob.gte.1951-01-01");
  });

  it("drops characters that have a meaning in a filter", () => {
    expect(patientQueries("smith),status.eq.(x")!.identity.join()).not.toMatch(/[()]/);
  });
});

describe("page ranking", () => {
  it("prefers a label over a keyword, and the role's own page on a tie", () => {
    expect(rankModules(MODULES, "lab", [])[0].id).toBe("lab");
    expect(rankModules(MODULES, "billing", []).map((m) => m.id)).toEqual(["finance"]);
    expect(rankModules(MODULES, "analytics", ["analytics"])[0].id).toBe("analytics");
    expect(rankModules(MODULES, "zzz", [])).toEqual([]);
  });

  it("lists pages first only when the text names one", () => {
    expect(pagesFirst(MODULES, "pharmacy")).toBe(true);
    expect(pagesFirst(MODULES, "smith")).toBe(false);
    expect(pagesFirst(MODULES, "la")).toBe(false);
  });
});
