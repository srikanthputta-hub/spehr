import { describe, expect, it } from "vitest";
import { VITAL_INFO, lastVitals, vitalFlag, type VitalsReading } from "@/lib/vitals";
import { buildDoses, type CriticalResult } from "@/lib/worklists";
import type { MedOrderRow } from "../types";
import { CHART_TABS, placeFromHash, SEARCH_PLACE } from "../tabs";
import { alert, lab, med, patient, scan } from "./fixtures";
import {
  alertFor,
  alertReason,
  dosesFor,
  type DoseContext,
  marGrid,
  marSections,
  medState,
  nextDue,
  orderState,
  orderStatusText,
  parseFrequency,
  slotDoses,
  statusText,
} from "./mar";
import {
  buildAnalytes,
  groupByPanel,
  newAndCritical,
  panelFor,
  parseRange,
  parseResult,
} from "./results";
import { pressKey, SEQUENCE_MS } from "./shortcuts";
import { buildTasks } from "./tasks";
import {
  buildTimeline,
  countByType,
  filterEvents,
  isCriticalImaging,
  sortEvents,
} from "./timeline";
import {
  axisDomain,
  axisTicks,
  direction,
  sparkShape,
  stayHours,
  vitalPoints,
  vitalRanges,
  vitalsSeries,
} from "./trend";

const T = (s: string) => Date.parse(`2026-12-22T${s}:00Z`);
const H = 3_600_000;
const ctx: DoseContext = { repeats: [], alerts: [], stop: null };
const repeat = (at: string, o = {}) => ({
  id: at,
  medication_order_id: "m1",
  given_at: `2026-12-22T${at}:00Z`,
  given_by: "N. Example",
  ...o,
});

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
  it("shades ranges that agree with the flags", () => {
    const r: VitalsReading = { hr: 80, sys: 115, dia: 70, spo2: 98, rr: 16, tempF: 98.6, at: "" };
    for (const [k, field] of [
      ["hr", "hr"],
      ["spo2", "spo2"],
      ["rr", "rr"],
      ["temp", "tempF"],
    ] as const) {
      const { lo, hi } = vitalRanges(k)[0];
      expect(vitalFlag({ ...r, [field]: lo }, k)).toBe("normal");
      expect(vitalFlag({ ...r, [field]: hi }, k)).toBe("normal");
      expect(vitalFlag({ ...r, [field]: lo! - 1 }, k)).toMatch(/low/);
    }
    const [sys, dia] = vitalRanges("bp");
    expect(vitalFlag({ ...r, sys: sys.hi!, dia: dia.hi! }, "bp")).toBe("normal");
    expect(vitalFlag({ ...r, sys: sys.hi! + 1 }, "bp")).toBe("high");
    expect(VITAL_INFO.bp.range).toContain("/");
    // 93/52 is low because of the diastolic; the systolic must not carry the mark.
    expect(vitalPoints([{ ...r, sys: 93, dia: 52 }], "bp")[0].parts).toEqual({
      value: null,
      second: "low",
    });
    expect(vitalPoints([r], "bp")[0]).toMatchObject({ value: 115, second: 70, flag: "normal" });
  });
  it("draws inside the box with the band in place", () => {
    const s = sparkShape(
      [
        { t: 0, value: 50 },
        { t: 10, value: 120 },
      ],
      { lo: 60, hi: 100 },
      96,
      28,
    );
    for (const q of s.points) {
      expect(q.x).toBeGreaterThanOrEqual(0);
      expect(q.x).toBeLessThanOrEqual(96);
      expect(q.y).toBeGreaterThanOrEqual(0);
      expect(q.y).toBeLessThanOrEqual(28);
    }
    expect(s.points[1].y).toBeLessThan(s.band!.top);
    expect(s.points[0].y).toBeGreaterThan(s.band!.bottom);
  });
  it("uses round axis marks around the values and the range", () => {
    expect(axisTicks([93, 95], [{ lo: 95, hi: 100 }])).toEqual([92, 94, 96, 98, 100]);
    expect(axisTicks([108], [{ lo: 60, hi: 100 }])).toEqual([60, 80, 100, 120]);
  });
  it("survives a flat line and says which way values move", () => {
    const [lo, hi] = axisDomain([5, 5], [null]);
    expect(hi).toBeGreaterThan(lo);
    expect(direction([4])).toBeNull();
    expect(direction([100, 102])).toBe("steady");
    expect(direction([4, 6])).toBe("rising");
    expect(direction([6, 4])).toBe("falling");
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
  it("reads every frequency the order screens offer", () => {
    expect(parseFrequency("Q8H")).toEqual({ kind: "every", hours: 8 });
    expect(parseFrequency("BID")).toEqual({ kind: "every", hours: 12 });
    expect(parseFrequency("QHS")).toEqual({ kind: "every", hours: 24 });
    expect(parseFrequency("Weekly")).toEqual({ kind: "every", hours: 168 });
    for (const f of ["Q6H PRN", "Q5min PRN x3", "Q2min PRN"])
      expect(parseFrequency(f).kind).toBe("prn");
    for (const f of ["Once", "Bolus"]) expect(parseFrequency(f).kind).toBe("once");
    for (const f of ["Infusion", "Continuous"]) expect(parseFrequency(f).kind).toBe("continuous");
    expect(parseFrequency("Q5min").kind).toBe("unknown");
    expect(parseFrequency(null).kind).toBe("unknown");
  });
  it("counts due doses from the dose given and separates passed ones", () => {
    const d = dosesFor(med({ frequency: "Q4H" }), T("15:30"), T("23:00"), ctx);
    expect(d.map((x) => [new Date(x.t).getUTCHours(), x.state])).toEqual([
      [10, "given"],
      [14, "not-charted"],
      [18, "due"],
      [22, "due"],
    ]);
  });
  it("counts from the last repeat dose, and never calls a dose that was given uncharted", () => {
    const d = dosesFor(med({ frequency: "Q4H" }), T("15:30"), T("20:00"), {
      ...ctx,
      repeats: [repeat("14:10"), repeat("12:00", { medication_order_id: "other" })],
    });
    expect(d).toEqual([
      { t: T("10:00"), state: "given" },
      { t: T("14:10"), state: "given" },
      { t: T("18:10"), state: "due" },
    ]);
  });
  it("calculates nothing when repeat doses could not be read or an alert is open or upheld", () => {
    const run = (o: Partial<DoseContext>) =>
      dosesFor(med({ frequency: "Q4H" }), T("15:30"), T("23:00"), { ...ctx, ...o }).length;
    const linked = (status: string) => [alert({ medication_order_id: "m1", status })];
    expect(run({ repeats: null })).toBe(1);
    expect(run({ alerts: linked("Pending Review") })).toBe(1);
    expect(run({ alerts: linked("Rejected") })).toBe(1);
    expect(run({ alerts: linked("Overridden") })).toBe(4);
  });
  it("agrees with the nursing worklist on the next due time", () => {
    for (const frequency of ["Q4H", "BID", "TID", "Daily", "QHS", "Weekly", "Q6H PRN", "Once"]) {
      const m = med({ frequency });
      const order = { ...m, mrn: "MRN-1", patient_mrn: "MRN-1", created_at: m.created_at! };
      const [row] = buildDoses([order], [], [repeat("11:00")], T("11:30"));
      const mine = nextDue(m, T("11:30"), { ...ctx, repeats: [repeat("11:00")] });
      expect(mine).toBe(row?.dueAt ?? null);
    }
  });
  it("agrees with the nursing worklist on the first dose, stopped orders and the end of a course", () => {
    const both = (o: Partial<MedOrderRow>, now: string, given: string[] = []) => {
      const m = med(o);
      const order = { ...m, mrn: "MRN-1", patient_mrn: "MRN-1", created_at: m.created_at! };
      const repeats = given.map((g) => repeat(g));
      const [row] = buildDoses([order], [], repeats, T(now));
      const next = dosesFor(m, T(now), T("23:59"), { ...ctx, repeats }).find((d) =>
        ["due", "not-charted", "unverified"].includes(d.state),
      );
      return [next?.t ?? null, row?.dueAt ?? null];
    };
    const first = { administered_at: null };
    // Ordered at 09:50: the first dose is due at 10:50, for every frequency but as needed.
    for (const frequency of ["Q8H", "Once", "Infusion", null])
      for (const status of ["Approved", "Dispensed", "PENDING_PHARMACY"])
        expect(both({ ...first, status, frequency }, "10:00")).toEqual([T("10:50"), T("10:50")]);
    expect(both({ ...first, status: "Approved" }, "13:00")).toEqual([T("10:50"), T("10:50")]);
    expect(both({ ...first, status: "Approved", frequency: "Q6H PRN" }, "10:00")).toEqual([
      null,
      null,
    ]);
    expect(both({ frequency: "Q4H" }, "11:00")).toEqual([T("14:00"), T("14:00")]);
    expect(both({ frequency: "Q4H", stopped_at: "2026-12-22T10:30:00Z" }, "11:00")).toEqual([
      null,
      null,
    ]);
    expect(both({ frequency: "Q4H", duration: "2 doses" }, "11:00")).toEqual([
      T("14:00"),
      T("14:00"),
    ]);
    expect(both({ frequency: "Q4H", duration: "2 doses" }, "15:00", ["14:00"])).toEqual([
      null,
      null,
    ]);
  });
  it("shows no later dose for a stopped drug, but when it was stopped", () => {
    const m = med({ frequency: "Q4H", stopped_at: "2026-12-22T12:00:00Z", stopped_by: "Dr. A" });
    expect(dosesFor(m, T("15:30"), T("23:00"), ctx)).toEqual([
      { t: T("10:00"), state: "given" },
      { t: T("12:00"), state: "stopped" },
    ]);
    expect(nextDue(m, T("15:30"), ctx)).toBeNull();
    expect(orderState(m)).toBe("stopped");
    expect(orderStatusText(m)).toMatch(/^Stopped .*by Dr\. A$/);
    expect(marSections([m]).stopped).toEqual([m]);
  });
  it("ends the calculated doses with the course", () => {
    const hours = (duration: string) =>
      dosesFor(med({ frequency: "Q4H", duration }), T("11:00"), T("23:59"), ctx).map((d) =>
        new Date(d.t).getUTCHours(),
      );
    expect(hours("3 doses")).toEqual([10, 14, 18]);
    expect(hours("30 days")).toEqual([10, 14, 18, 22]);
  });
  it("still calls a dose due within the grace hour", () => {
    expect(dosesFor(med({ frequency: "Q4H" }), T("14:59"), T("15:00"), ctx)[1].state).toBe("due");
  });
  it("makes nothing due after discharge, and nothing at all for once, as-needed or home", () => {
    expect(
      dosesFor(med({ frequency: "Q4H" }), T("20:00"), T("23:00"), { ...ctx, stop: T("13:00") }),
    ).toHaveLength(1);
    for (const frequency of ["Once", "Q6H PRN", "Infusion", null])
      expect(dosesFor(med({ frequency }), T("20:00"), T("23:00"), ctx)).toHaveLength(1);
    expect(dosesFor(med({ status: "Home Medication" }), T("20:00"), T("23:00"), ctx)).toEqual([]);
  });
  it("never shows a held or rejected order as given or due", () => {
    for (const [status, state] of [
      ["HELD_SAFETY_REVIEW", "held"],
      ["REJECTED_SAFETY_ALERT", "rejected"],
    ])
      expect(dosesFor(med({ status }), T("20:00"), T("23:00"), ctx)).toEqual([
        { t: T("09:50"), state },
      ]);
  });
  it("puts each dose in its column, edges included, and drops the rest", () => {
    const grid = marGrid(T("12:20"), 1, 12);
    expect(grid.slots).toHaveLength(12);
    expect(grid.slots.some((s) => s <= T("12:20") && T("12:20") < s + H)).toBe(true);
    const at = (t: number) =>
      slotDoses([{ t, state: "given" }], grid).findIndex((c) => c.length > 0);
    expect(at(grid.slots[3])).toBe(3);
    expect(at(grid.slots[3] + H - 1)).toBe(3);
    expect(at(grid.slots[0] - 1)).toBe(-1);
    expect(at(grid.end)).toBe(-1);
    expect(marGrid(T("12:20"), 1, 12, -1).slots[0]).toBe(grid.slots[0] - 6 * H);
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

describe("tasks", () => {
  const base = {
    labs: [],
    imaging: [],
    repeats: [],
    alerts: [],
    criticals: [],
    now: T("17:00"),
    discharged: false,
  };
  it("puts a held order first, then doses by time, then open orders", () => {
    const t = buildTasks({
      ...base,
      meds: [
        med({ id: "g" }),
        med({ id: "h", status: "HELD_SAFETY_REVIEW" }),
        med({ id: "d", frequency: "Daily" }),
      ],
      labs: [lab("l", "Sodium", null, "2026-12-22T16:00:00Z", { status: "Ordered" })],
      imaging: [scan()],
    });
    expect(t.map((x) => x.id)).toEqual(["held-h", "due-g", "lab-l"]);
    expect(t[1].due).toBe(T("18:00"));
    expect(nextDue(med({ frequency: "Once" }), T("17:00"), ctx)).toBeNull();
  });
  it("asks to check an order whose calculated doses passed uncharted", () => {
    const t = buildTasks({ ...base, now: T("20:00"), meds: [med({ frequency: "Q4H" })] });
    expect(t.map((x) => [x.id, x.due])).toEqual([
      ["check-m1", T("18:00")],
      ["due-m1", T("22:00")],
    ]);
  });
  it("asks for a critical result to be acknowledged before anything else", () => {
    const t = buildTasks({
      ...base,
      meds: [med({ id: "h", status: "HELD_SAFETY_REVIEW" })],
      criticals: [
        {
          result_kind: "lab",
          result_id: "k",
          mrn: "MRN-1",
          test_name: "Potassium",
          result_text: "6.9 mmol/L",
          resulted_at: "2026-12-22T16:50:00Z",
        } as CriticalResult,
      ],
    });
    expect(t.map((x) => x.id)).toEqual(["critical-k", "held-h"]);
    expect(t[0]).toMatchObject({
      title: "Acknowledge critical result: Potassium 6.9 mmol/L",
      urgent: true,
      due: T("17:20"),
    });
  });
  it("lists nothing after discharge", () => {
    expect(buildTasks({ ...base, discharged: true, meds: [med()] })).toEqual([]);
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
    doses: [repeat("18:00")],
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
    expect(countByType(events)).toEqual({
      Admission: 1,
      Order: 5,
      Result: 2,
      Alert: 2,
      Note: 1,
      Administration: 2,
    });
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
  it("filters by type, and shows everything when none is chosen", () => {
    expect(filterEvents(events, new Set(["Alert"])).map((e) => e.id)).toEqual(["ad-a1", "a-a1"]);
    expect(filterEvents(events, new Set())).toHaveLength(events.length);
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

describe("tabs and shortcuts", () => {
  it("keeps the clinical order and gives every section one address", () => {
    expect(CHART_TABS.map((t) => t.label)).toEqual([
      "Summary",
      "Results",
      "Medications",
      "Orders",
      "Notes",
      "History",
      "Administrative",
    ]);
    const ids = CHART_TABS.flatMap((t) => [t.key, ...t.sections.map((s) => s.id)]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(CHART_TABS.map((t) => t.shortcut)).size).toBe(CHART_TABS.length);
  });
  it("opens the tab that owns a section, and the summary for anything else", () => {
    expect(placeFromHash("#vitals")).toEqual({ tab: "results", section: "vitals" });
    expect(placeFromHash("orders")).toEqual({ tab: "orders", section: null });
    expect(placeFromHash("nonsense")).toEqual({ tab: "summary", section: null });
    for (const a of Object.values(SEARCH_PLACE)) expect(placeFromHash(a).tab).not.toBe("summary");
  });
  it("opens a tab on g then its letter, in time", () => {
    const g = pressKey({ goAt: null }, "g", 0).state;
    expect(pressKey(g, "m", 500).action).toEqual({ type: "tab", tab: "medications" });
    expect(pressKey(g, "m", SEQUENCE_MS + 1).action).toBeNull();
    expect(pressKey(g, "x", 10)).toEqual({ state: { goAt: null }, action: null });
    expect(pressKey({ goAt: null }, "m", 0).action).toBeNull();
    expect(pressKey({ goAt: null }, "?", 0).action).toEqual({ type: "help" });
  });
});
