import { describe, expect, it } from "vitest";
import { lastVitals } from "@/lib/vitals";

import type { MedOrderRow } from "../types";
import { CHART_TABS, tabFromHash } from "../tabs";
import { alert, lab, med, patient, scan } from "./fixtures";
import { alertFor, alertReason, marSections, medState, statusText } from "./mar";
import {
  buildAnalytes,
  groupByPanel,
  newAndCritical,
  panelFor,
  parseRange,
  parseResult,
} from "./results";

import { buildTimeline, isCriticalImaging, sortEvents } from "./timeline";
import { stayHours, vitalsSeries } from "./trend";

const T = (s: string) => Date.parse(`2026-12-22T${s}:00Z`);
const H = 3_600_000;

describe("reading a stored result", () => {
  it("takes value, unit, flag and range from both stored formats", () => {
    const long = parseResult(
      "Potassium",
      "Potassium: 6.4 mmol/L [HIGH]  (Reference 3.5–5.1 mmol/L)\nSpecimen: Serum",
      "male",
    );
    expect(long).toMatchObject({
      text: "6.4",
      value: 6.4,
      unit: "mmol/L",
      flag: "high",
      ref: "3.5–5.1",
    });
    const short = parseResult(
      "Potassium",
      "Potassium: 2.9 mmol/L [L] (ref 3.5–5.1 mmol/L)",
      "male",
    );
    expect(short).toMatchObject({ value: 2.9, flag: "low", range: { lo: 3.5, hi: 5.1 } });
  });

  it("keeps 10*3/uL whole and does not read a name's digits as the value", () => {
    expect(
      parseResult("WBC", "WBC: 19.1 10*3/uL [HIGH]  (Reference 4.0–11.0 10*3/uL)", null),
    ).toMatchObject({
      value: 19.1,
      unit: "10*3/uL",
    });
    expect(
      parseResult("Arterial pCO2", "Arterial pCO2: 75 mmHg [HIGH]  (Reference 35–45 mmHg)", null)
        .value,
    ).toBe(75);
    expect(
      parseResult("PT/INR", "PT/INR: 1.2 — [NORMAL]  (Reference 0.9–1.2 —)", null),
    ).toMatchObject({
      value: 1.2,
      unit: "",
      flag: null,
      ref: "0.9–1.2",
    });
  });

  it("gives a critical result its direction, and flags an out-of-range value the text calls normal", () => {
    expect(
      parseResult(
        "Neutrophils, absolute",
        "Neutrophils, absolute: 0.1 10*3/uL [CRITICAL]  (Reference 1.8–7.7 10*3/uL)",
        null,
      ).flag,
    ).toBe("critical-low");
    expect(parseResult("X", "X: 9 [CRITICAL HIGH]", null).flag).toBe("critical-high");
    expect(parseResult("X", "X: 9 u [C] (ref none)", null).flag).toBe("critical");
    expect(
      parseResult("Sodium", "Sodium: 150 mmol/L [NORMAL]  (Reference 135–145 mmol/L)", null).flag,
    ).toBe("high");
  });

  it("keeps the sex-specific haemoglobin range", () => {
    const stored = "Hemoglobin: 13.0 g/dL [NORMAL]  (Reference 12.0–17.0 g/dL)";
    expect(parseResult("Hemoglobin", stored, "male")).toMatchObject({
      flag: "low",
      ref: "13.5–17.5",
    });
    expect(parseResult("Hemoglobin", stored, "female")).toMatchObject({
      flag: null,
      ref: "12.0–15.5",
    });
  });

  it("shows text without a single value as it is", () => {
    const r = parseResult("Hematocrit", "Hematocrit: finalized by workflow sweep", null);
    expect(r).toMatchObject({
      value: null,
      flag: null,
      ref: "",
      text: "finalized by workflow sweep",
    });
    expect(parseResult("Blood pressure", "120/80", null).value).toBeNull();
    expect(parseResult("X", null, null).text).toBe("No value");
  });

  it("reads one-sided ranges", () => {
    expect(parseRange("<0.04")).toEqual({ lo: null, hi: 0.04 });
    expect(parseRange(">90")).toEqual({ lo: 90, hi: null });
    expect(parseRange("negative")).toBeNull();
  });
});

describe("results by panel", () => {
  it("puts look-alike names in their own panels", () => {
    expect(panelFor("Hemoglobin A1c")).toBe("Endocrine and lipids");
    expect(panelFor("Lactate Dehydrogenase")).toBe("Inflammation");
    expect(panelFor("Lactate")).toBe("Blood gas and perfusion");
    expect(panelFor("Urine WBC")).toBe("Urine and microbiology");
    expect(panelFor("Alkaline Phosphatase")).toBe("Liver and pancreas");
    expect(panelFor("Something new")).toBe("Other tests");
  });

  it("collects one test over time, oldest first, and never mixes units", () => {
    const k = (id: string, v: number, at: string, unit = "mmol/L") =>
      lab(id, "Potassium", `Potassium: ${v} ${unit} [NORMAL]  (Reference 3.5–5.1 ${unit})`, at);
    const out = buildAnalytes(
      [
        k("2", 4.4, "2026-12-22T12:00:00Z"),
        k("1", 4.1, "2026-12-22T08:00:00Z"),
        k("3", 4.0, "2026-12-22T09:00:00Z", "mg/dL"),
      ],
      null,
    );
    expect(out).toHaveLength(2);
    expect(out[0].points.map((p) => p.value)).toEqual([4.1, 4.4]);
    expect(out[0].change).toBe(0.3);
  });

  it("orders panels clinically, and the summary by severity then time", () => {
    const rows = [
      lab(
        "a",
        "Sodium",
        "Sodium: 140 mmol/L [NORMAL]  (Reference 135–145 mmol/L)",
        "2026-12-22T12:00:00Z",
      ),
      lab(
        "b",
        "WBC",
        "WBC: 14 10*3/uL [HIGH]  (Reference 4.0–11.0 10*3/uL)",
        "2026-12-22T09:00:00Z",
      ),
      lab(
        "c",
        "Lactate",
        "Lactate: 6 mmol/L [CRITICAL]  (Reference 0.5–2.2 mmol/L)",
        "2026-12-22T08:00:00Z",
      ),
    ];
    const a = buildAnalytes(rows, null);
    expect(groupByPanel(a).map((g) => g.panel)).toEqual([
      "Complete blood count",
      "Chemistry",
      "Blood gas and perfusion",
    ]);
    expect(newAndCritical(a).map((x) => x.name)).toEqual(["Lactate", "WBC", "Sodium"]);
  });
});

describe("vital sign trends", () => {
  const p = {
    mrn: "MRN-1",
    admission_time: "2026-12-22T08:00:00Z",
    chief_complaint: "Fever",
    diagnosis: null,
  };
  it("covers the stay by the hour, ends on the last reading and never starts before admission", () => {
    const latest = lastVitals(p as never, T("12:30"));
    const s = vitalsSeries(p as never, T("12:30"), 24, latest);
    expect(s[0].at).toBe("2026-12-22T08:00:00.000Z");
    expect(s[s.length - 1]).toBe(latest);
    expect(latest?.at).toBe("2026-12-22T12:00:00.000Z");
    expect(s.length).toBe(5);
    expect(vitalsSeries(p as never, T("12:30"), 2, latest)).toHaveLength(3);
  });
  it("caps the stay at 72 hours", () => {
    expect(stayHours("2026-12-01T00:00:00Z", T("00:00"))).toBe(72);
    expect(stayHours("2026-12-22T08:00:00Z", T("08:10"))).toBe(1);
  });
});

describe("administration record", () => {
  it("reads order statuses, whatever their case", () => {
    expect(medState("HELD_SAFETY_REVIEW")).toBe("held");
    expect(medState("REJECTED_SAFETY_ALERT")).toBe("rejected");
    expect(medState("Home Medication")).toBe("home");
    expect(medState("administered")).toBe("active");
    expect(medState("Pending Verification")).toBe("awaiting");
    expect(medState("Discontinued")).toBe("stopped");
    expect(statusText("Pending Verification")).toBe("Awaiting pharmacist verification");
  });
  it("finds the alert behind an order and reads its reason", () => {
    const m = med({ id: "x", medication_name: "Amoxicillin", status: "REJECTED_SAFETY_ALERT" });
    expect(alertFor(m, [alert()])?.id).toBe("a1");
    expect(alertFor(m, [alert({ medication_order_id: "other" })])).toBeNull();
    expect(
      alertFor(m, [alert({ id: "z" }), alert({ id: "y", medication_order_id: "x" })])?.id,
    ).toBe("y");
    expect(alertReason(alert())).toBe('Allergy Conflict — amoxicillin matches "Penicillin"');
    expect(alertReason(alert({ family: null }))).toBe("Drug-Allergy");
  });
  it("lists held orders first and keeps rejected and home ones apart", () => {
    const s = marSections([
      med({ id: "1" }),
      med({ id: "2", status: "HELD_SAFETY_REVIEW" }),
      med({ id: "3", status: "REJECTED_SAFETY_ALERT" }),
      med({ id: "4", status: "Home Medication" }),
    ]);
    expect([s.current, s.stopped, s.home].map((l) => l.map((m) => m.id))).toEqual([
      ["2", "1"],
      ["3"],
      ["4"],
    ]);
  });
});

describe("timeline", () => {
  const events = buildTimeline({
    patient: patient(),
    complaint: "Fever",
    labs: [
      lab(
        "1",
        "Lactate",
        "Lactate: 6 mmol/L [CRITICAL]  (Reference 0.5–2.2 mmol/L)",
        "2026-12-22T09:30:00Z",
        {
          ordered_at: "2026-12-22T09:00:00Z",
        },
      ),
      lab("2", "Sodium", "Sodium: 140 mmol/L", "2026-12-22T09:00:00Z", { status: "Processing" }),
    ],
    meds: [
      med({ verified_by: "P. Smith, PharmD" }),
      med({ id: "m2", status: "HELD_SAFETY_REVIEW" }),
    ],
    doses: [
      {
        id: "18:00",
        medication_order_id: "m1",
        given_at: "2026-12-22T18:00:00Z",
        given_by: "N. Example",
      },
    ],
    imaging: [scan()],
    alerts: [alert()],
    notes: [
      {
        id: "n",
        author_name: "S",
        author_role: "RN",
        note_type: "Progress Note",
        content: "x",
        signed_at: null,
      },
    ],
  });
  it("merges every source, newest first, undated last", () => {
    expect(events[0]).toMatchObject({
      id: "md-18:00",
      detail: "2 g · IV · Given by N. Example",
    });
    expect(events[1]).toMatchObject({
      id: "ma-m1",
      detail: expect.stringContaining("Verified by P. Smith"),
    });
    expect(events[events.length - 1].id).toBe("n-n");
    expect(events[events.length - 2].id).toBe("admission");
    const count = (type: string) => events.filter((e) => e.type === type).length;
    for (const [type, n] of Object.entries({
      Admission: 1,
      Order: 5,
      Result: 2,
      Alert: 2,
      Note: 1,
      Medication: 2,
    }))
      expect([type, count(type)]).toEqual([type, n]);
  });
  it("never shows a value that has not been released", () => {
    expect(events.some((e) => e.id === "lr-2")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("140");
  });
  it("marks critical results and shows a held order as held, not given", () => {
    expect(events.find((e) => e.id === "lr-1")).toMatchObject({ critical: true });
    expect(events.find((e) => e.id === "lr-1")?.detail).toBe(
      "6 mmol/L CRITICAL H · Reference 0.5–2.2",
    );
    expect(events.find((e) => e.id === "mo-m2")?.detail).toContain("Held for safety review");
    expect(events.some((e) => e.id === "ma-m2")).toBe(false);
  });
  it("puts the result above its order when both carry the same time", () => {
    const e = (id: string, type: "Order" | "Result") => ({
      id,
      type,
      at: "2026-12-22T09:00:00Z",
      title: "",
      detail: "",
    });
    expect(sortEvents([e("o", "Order"), e("r", "Result")]).map((x) => x.id)).toEqual(["r", "o"]);
  });
  it("reads a critical call only from the radiologist's own words", () => {
    expect(isCriticalImaging({ impression: "Abscess. Critical result.", report_text: null })).toBe(
      true,
    );
    expect(isCriticalImaging({ impression: "No critical findings.", report_text: null })).toBe(
      false,
    );
    expect(isCriticalImaging({ impression: "Critical care follow-up", report_text: null })).toBe(
      false,
    );
  });
});

describe("tabs", () => {
  it("opens the tab an address names, and the summary for anything else", () => {
    expect(new Set(CHART_TABS.map((t) => t.key)).size).toBe(11);
    for (const t of CHART_TABS) expect(tabFromHash(`#${t.key}`)).toBe(t.key);
    for (const h of ["", "#nothing", "#constructor"]) expect(tabFromHash(h)).toBe("summary");
  });

  it("still opens links saved while the chart had other tabs", () => {
    expect(["#mar", "#vitals", "#results", "#notes"].map(tabFromHash)).toEqual([
      "medications",
      "flowsheets",
      "diagnostics",
      "providernotes",
    ]);
  });
});
