/** The rules behind the workflow consistency fixes: booking, crosswalk, staffing, panels, imaging codes, UTC times. */
import { describe, expect, it, vi } from "vitest";
import {
  APPT_STATUSES,
  appointmentStatusLabel,
  endFromDuration,
  nextQuarterHour,
  patientSearchFilters,
  toLocalInput,
} from "./appointment-booking";
import { templateForDepartment, templateForPresentation } from "./auto-doc-catalog";
import { composeCharges } from "./billing-pricing";
import { DEPARTMENTS, PATIENT_COMPLAINTS } from "./chief-complaints";
import { formatDateTimeUtc, formatDateUtc, formatTimeUtc } from "./format-time";
import { imagingCodesLine, imagingCptLabel, snomedByCpt, type ImagingOrder } from "./imaging-codes";
import { LAB_LOINC, labLoincFor, lookupLabLoinc } from "./lab-loinc-map";
import { LOCAL_CROSSWALK, crosswalkWithFallback, localCrosswalk } from "./local-crosswalk";
import {
  DEFAULT_ORDER_PANELS,
  panelOrderRows,
  panelsToOffer,
  planPanelOrder,
  type OrderPanel,
} from "./order-panels";
import { PMH_MAP } from "./pmh-map";
import {
  directoryRate,
  encounterCounts,
  formatShiftHours,
  staffLoad,
  windowStart,
} from "./shift-staffing";
import { LAB_CATALOG } from "@/constants/clinical-catalog";

/** LOINC's mod-10 check digit. */
function loincValid(code: string): boolean {
  const m = /^(\d{1,7})-(\d)$/.exec(code);
  if (!m) return false;
  const sum = [...m[1]].reverse().reduce((s, c, i) => {
    const v = i % 2 === 0 ? Number(c) * 2 : Number(c);
    return s + (v > 9 ? v - 9 : v);
  }, 0);
  return (10 - (sum % 10)) % 10 === Number(m[2]);
}

describe("lab names to LOINC", () => {
  it("holds only codes with a valid check digit", () => {
    for (const l of LAB_LOINC) expect(loincValid(l.code), `${l.display} ${l.code}`).toBe(true);
  });

  it("codes every lab the app orders or simulates, with the template's own code where it has one", () => {
    for (const l of LAB_CATALOG) expect(lookupLabLoinc(l.name), l.name).not.toBeNull();
    const templates = [
      ...DEPARTMENTS.map(templateForDepartment),
      ...PATIENT_COMPLAINTS.map((c) => templateForPresentation(c.text, c.department)),
    ];
    for (const t of templates)
      for (const l of t.labs) expect(lookupLabLoinc(l.name)?.code, l.name).toBe(l.loinc);
  });

  it.each([
    ["BUN", "3094-0"],
    ["INR", "6301-6"],
    ["PT/INR", "6301-6"],
    ["Prothrombin Time", "5902-2"],
    ["Magnesium", "19123-9"],
    ["Lactate", "2524-7"],
    ["Lactate Dehydrogenase", "14804-9"],
    ["Urine pH", "5803-2"],
    ["Arterial pH", "2744-1"],
    ["Arterial pCO2", "2019-8"],
    ["Bicarbonate", "2028-9"],
    ["CBC Pack", "58410-2"],
    ["Metabolic Panel CMP", "24323-8"],
    ["Troponin I", "10839-9"],
    ["hs-Troponin T", "67151-1"],
    ["Creatine Kinase", "2157-6"],
    ["Procalcitonin", "33959-8"],
    ["Ionized Calcium", "1995-0"],
  ])("%s is %s", (name, code) => expect(lookupLabLoinc(name)?.code).toBe(code));

  it("shows a row's own code first, then the one for its name, then nothing", () => {
    expect(labLoincFor({ test_type: "BUN", loinc_code: "9999-9" })).toEqual({
      code: "9999-9",
      display: "BUN",
    });
    expect(labLoincFor({ test_type: "BUN", loinc_code: null })?.code).toBe("3094-0");
    expect(labLoincFor({ test_type: "Unheard of test" })).toBeNull();
  });
});

describe("booking an appointment", () => {
  it("ends after the chosen duration, across midnight too", () => {
    expect(endFromDuration("2026-12-22T09:00", 30)).toBe("2026-12-22T09:30");
    expect(endFromDuration("2026-12-22T23:45", 30)).toBe("2026-12-23T00:15");
    expect(endFromDuration("", 30)).toBe("");
  });

  it("starts at the next quarter hour", () => {
    expect(toLocalInput(nextQuarterHour(new Date(2026, 11, 22, 9, 1)))).toBe("2026-12-22T09:15");
    expect(toLocalInput(nextQuarterHour(new Date(2026, 11, 22, 9, 15)))).toBe("2026-12-22T09:15");
  });

  it("shows words, not codes, for every status", () => {
    for (const s of APPT_STATUSES) expect(appointmentStatusLabel(s)).not.toBe(s);
    expect(appointmentStatusLabel("noshow")).toBe("No-show");
    expect(appointmentStatusLabel("on-hold")).toBe("On-hold");
  });

  it("searches name and MRN per word and drops filter syntax", () => {
    expect(patientSearchFilters("a")).toBeNull();
    expect(patientSearchFilters("%,(")).toBeNull();
    const f = patientSearchFilters("Ann MRN-12,id.eq.1")!;
    expect(f[0]).toBe(
      "name.ilike.%Ann%,first_name.ilike.%Ann%,last_name.ilike.%Ann%,mrn.ilike.%Ann%",
    );
    expect(f[1]).toContain("mrn.ilike.%MRN-12%");
    expect(f.join("")).not.toContain("id.eq");
  });
});

describe("local crosswalk", () => {
  const S = "SNOMED CT";
  const I = "ICD-10-CM";

  it("answers the app's own example both ways", () => {
    expect(localCrosswalk(S, "422504002", I).matches).toMatchObject([
      { code: "I63.9", source: "local map" },
    ]);
    expect(localCrosswalk(I, "i639", S).matches[0].code).toBe("422504002");
    expect(localCrosswalk("LOINC", "718-7", "CPT").matches).toEqual([]);
    expect(localCrosswalk(S, "", I).matches).toEqual([]);
  });

  it("holds each SNOMED code once and agrees with the history checkbox map", () => {
    expect(new Set(LOCAL_CROSSWALK.map((r) => r[0])).size).toBe(LOCAL_CROSSWALK.length);
    for (const p of PMH_MAP)
      expect(localCrosswalk(S, p.snomed_code, I).matches[0]?.code, p.label).toBe(p.icd10_code);
  });

  it("prefers UMLS, falls back when it is empty or down, and reports a failure it cannot cover", async () => {
    const umls = vi.fn(async () => ({
      data: { matches: [{ code: "X1", name: "x" }] },
      error: null,
    }));
    const empty = async () => ({ data: { matches: [], result: null }, error: null });
    const down = async () => ({ data: null, error: { message: "UMLS is down" } });
    expect((await crosswalkWithFallback(umls, S, "422504002", I)).matches).toMatchObject([
      { code: "X1", source: "UMLS" },
    ]);
    for (const ask of [empty, down])
      expect((await crosswalkWithFallback(ask, S, "422504002", I)).matches).toMatchObject([
        { code: "I63.9", source: "local map" },
      ]);
    expect((await crosswalkWithFallback(empty, S, "1", I)).matches).toEqual([]);
    await expect(crosswalkWithFallback(down, S, "1", I)).rejects.toThrow("UMLS is down");
  });
});

describe("site manager figures", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");

  it("counts only what happened in the last 36 hours, and everyone admitted now", () => {
    expect(windowStart(now)).toBe("2026-12-21T00:00:00.000Z");
    expect(
      encounterCounts(
        [
          { status: "Admitted", admission_time: "2026-12-15T00:00:00Z" },
          { status: "Admitted", admission_time: "2026-12-22T00:00:00Z" },
          {
            status: "Discharged",
            admission_time: "2026-12-15T00:00:00Z",
            discharge_time: "2026-12-22T01:00:00Z",
          },
          {
            status: "Discharged",
            admission_time: "2026-12-14T00:00:00Z",
            discharge_time: "2026-12-16T00:00:00Z",
          },
        ],
        now,
      ),
    ).toEqual({ admissions: 1, admitted: 2, discharges: 1 });
  });

  it("never rounds remaining time to 0h", () => {
    expect(formatShiftHours(0.4)).toBe("24m");
    expect(formatShiftHours(11.6)).toBe("11h 36m");
    expect(formatShiftHours(12)).toBe("12h");
  });

  it("says what one nurse carries of the census and how many the census takes", () => {
    expect(staffLoad(19, 5)).toEqual({ assigned: 5, needed: 4, beyond: 14 });
    expect(staffLoad(0, 5)).toEqual({ assigned: 0, needed: 0, beyond: 0 });
    expect(staffLoad(19, 0)).toEqual({ assigned: 0, needed: 0, beyond: 0 });
  });

  it("takes pay from the staff directory", () => {
    const at = "St. Jude Medical Center";
    const staff = [
      { name: "Alex Wong, CLT", role: "Clinical Lab Tech", facility_name: at, hourly_rate: 29 },
      {
        name: "Amina Diop, PharmD",
        role: "Clinical Pharmacist",
        facility_name: at,
        hourly_rate: 60,
      },
    ];
    const rate = (name: string, role: string, facility = at) =>
      directoryRate(staff, { name, role, facility });
    expect(rate("Alex Wong, CLT", "Lab")).toEqual({ rate: 29, basis: "person" });
    expect(rate("Owen Sullivan, PharmD", "PharmD")).toEqual({ rate: 60, basis: "role" });
    expect(rate("Nobody", "RN")).toBeNull();
    expect(rate("Alex Wong, CLT", "Lab", "Memorial Hospital")).toBeNull();
  });
});

describe("built-in order panels", () => {
  it("are offered only while nothing is published", () => {
    const published = [{ setId: "x" } as OrderPanel];
    expect(panelsToOffer(published)).toBe(published);
    expect(panelsToOffer([]).map((p) => p.setId)).toEqual(
      expect.arrayContaining([
        "builtin:cbc",
        "builtin:bmp",
        "builtin:cmp",
        "builtin:troponin",
        "builtin:sepsis",
      ]),
    );
  });

  it("code every member and give each a distinct test name", () => {
    const size = Object.fromEntries(DEFAULT_ORDER_PANELS.map((p) => [p.setId, p.members.length]));
    expect(size).toEqual({
      "builtin:cbc": 5,
      "builtin:bmp": 8,
      "builtin:cmp": 14,
      "builtin:troponin": 3,
      "builtin:sepsis": 9,
      "builtin:coag": 5,
      "builtin:abg": 4,
    });
    for (const p of DEFAULT_ORDER_PANELS)
      expect(new Set(p.members.map((m) => m.display)).size).toBe(p.members.length);
  });

  it("order the three troponin draws as three orders, and none while one is open", () => {
    const troponin = DEFAULT_ORDER_PANELS.find((p) => p.setId === "builtin:troponin")!;
    const { toOrder } = planPanelOrder(troponin, []);
    const rows = panelOrderRows(troponin, toOrder, {
      mrn: "M1",
      patientName: null,
      facility: null,
      diagnosis: null,
    });
    expect(rows.map((r) => [r.test_type, r.loinc_code])).toEqual([
      ["Troponin I (0 h)", "10839-9"],
      ["Troponin I (3 h)", "10839-9"],
      ["Troponin I (6 h)", "10839-9"],
    ]);
    expect(rows[0].coding_source).toBe("built-in-panel:Troponin Series");
    expect(
      planPanelOrder(troponin, [{ loinc_code: "10839-9", status: "Ordered" }]).toOrder,
    ).toEqual([]);
  });
});

describe("imaging codes", () => {
  const ct: ImagingOrder & { modality: string } = {
    snomed_code: "169071000",
    exam_type: "CT Abdomen/Pelvis",
    modality: "CT",
  };

  it("names the CPT the contrast choice decides, and both while it is open", () => {
    expect(imagingCptLabel({ ...ct, contrast: true })).toBe("CPT 74177");
    expect(imagingCptLabel({ ...ct, contrast: false })).toBe("CPT 74176");
    expect(imagingCptLabel(ct)).toBe("CPT 74176 without or 74177 with contrast");
    expect(imagingCodesLine({ ...ct, contrast: true })).toBe(
      "SNOMED 169071000 · CPT 74177 · With contrast",
    );
  });

  it("says so when billing has no CPT for the exam", () => {
    expect(
      imagingCodesLine({ snomed_code: "40701008", exam_type: "Echocardiogram", modality: "US" }),
    ).toBe("SNOMED 40701008 · No CPT mapped (not billed)");
  });

  it("matches the code billing puts on the invoice", () => {
    const order = { ...ct, report_text: "Helical CT with intravenous contrast." };
    const line = composeCharges({
      admissionTime: "2026-01-01T00:00:00Z",
      dischargeTime: "2026-01-02T00:00:00Z",
      room: null,
      meds: [],
      labs: [],
      imagingOrders: [
        { snomed: order.snomed_code, exam_type: order.exam_type, report_text: order.report_text },
      ],
    }).find((c) => c.codeSystem === "CPT")!;
    expect(imagingCptLabel(order)).toBe(`CPT ${line.code}`);
    expect(snomedByCpt([order, order]).get(line.code)).toEqual(["169071000"]);
  });
});

describe("UTC timestamps", () => {
  it("show the UTC clock with its label, whatever offset the value has", () => {
    expect(formatDateTimeUtc("2026-12-22T23:05:09-05:00")).toBe("Dec 23, 2026 04:05 UTC");
    expect(formatDateTimeUtc("2026-12-22T04:05:09Z", { seconds: true })).toBe(
      "Dec 22, 2026 04:05:09 UTC",
    );
    expect(formatTimeUtc("2026-12-22T04:05:09Z")).toBe("04:05 UTC");
    expect(formatDateUtc("2026-12-22T23:59:00-05:00")).toBe("Dec 23, 2026");
  });

  it("show a placeholder for a missing or broken value", () => {
    expect(formatDateTimeUtc(null)).toBe("—");
    expect(formatDateTimeUtc("not a date", { empty: "Just now" })).toBe("Just now");
  });
});
