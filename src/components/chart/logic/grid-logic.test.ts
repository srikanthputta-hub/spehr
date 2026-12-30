import { describe, expect, it } from "vitest";
import { alert, lab, med, scan } from "./fixtures";
import { resultColumns } from "./flowsheet";
import { doseSummary, givenBy, initials, isDueNow, marKind } from "./mar";
import { orderLines, testStatus } from "./orders";
import { buildAnalytes, groupByPanel } from "./results";
import { buildTasks } from "./tasks";

const at = (t: string) => `2026-12-22T${t}:00Z`;
const T = (t: string) => Date.parse(at(t));

describe("results by time", () => {
  const columns = (...rows: [test: string, value: string, time: string][]) =>
    resultColumns(
      buildAnalytes(
        rows.map(([test, value, time], i) => lab(`${i}`, test, `${test}: ${value} mmol/L`, time)),
        "female",
      ),
    ).map((c) => [...c.cells.values()].map((p) => `${p.row.test_type} ${p.text}`).sort());

  it("puts one collection in one column, newest first", () => {
    expect(
      columns(
        ["Sodium", "140", at("08:00")],
        ["Potassium", "4", at("08:06")],
        ["Sodium", "138", at("12:00")],
      ),
    ).toEqual([["Sodium 138"], ["Potassium 4", "Sodium 140"]]);
  });
  it("never hides a value repeated within the same minutes, nor one without a time", () => {
    expect(
      columns(
        ["Sodium", "140", at("08:00")],
        ["Sodium", "141", at("08:05")],
        ["Sodium", "139", "unknown"],
      ),
    ).toEqual([["Sodium 141"], ["Sodium 140"], ["Sodium 139"]]);
  });
  it("lists the tests of a panel in reading order", () => {
    const names = ["Glucose", "Potassium", "Zinc (chemistry, metabolic)", "Creatinine", "Sodium"];
    const [panel] = groupByPanel(
      buildAnalytes(
        names.map((n) => lab(n, n, `${n}: 1`, at("08:00"))),
        null,
      ),
    );
    expect(panel.analytes.map((a) => a.name)).toEqual([
      "Sodium",
      "Potassium",
      "Creatinine",
      "Glucose",
      "Zinc (chemistry, metabolic)",
    ]);
  });
});

describe("order list", () => {
  it("puts finished tests ordered together on one line and keeps open ones apart", () => {
    const o = { ordered_at: at("08:00") };
    const lines = orderLines(
      [med({ id: "h", status: "HOME_MEDICATION" }), med({ status: "Cancelled" })],
      [
        lab("1", "Sodium", "Sodium: 1", at("09:00"), o),
        lab("2", "Potassium", "Potassium: 1", at("09:10"), o),
        lab("3", "Troponin", null, at("08:00"), { ...o, status: "Ordered" }),
        lab("4", "Lactate", null, at("08:00"), { ...o, status: "Processing" }),
      ],
      [scan()],
    );
    expect(lines.map((l) => [l.kind, l.open, l.labs?.map((x) => x.test_type).join("+")])).toEqual([
      ["med", false, undefined],
      ["imaging", false, undefined],
      ["lab", false, "Sodium+Potassium"],
      ["lab", true, "Troponin"],
      ["lab", true, "Lactate"],
    ]);
  });
  it("says a status in ward words and shows one it does not know as stored", () => {
    expect(["Reported", "PROCESSING", null, "ON_HOLD_VENDOR"].map(testStatus)).toEqual([
      "Final",
      "In progress",
      "Ordered",
      "On hold vendor",
    ]);
  });
});

describe("medicines grid", () => {
  const ctx = { repeats: [], alerts: [], stop: null };
  it("sorts orders into scheduled, as needed and continuous", () => {
    expect(
      ["Q8H", "Q6H PRN", "Continuous infusion", "at teatime"].map((frequency) =>
        marKind({ frequency }),
      ),
    ).toEqual(["scheduled", "prn", "continuous", "scheduled"]);
  });
  it("counts a dose as due from an hour before", () => {
    const due = [{ t: T("18:00"), state: "due" as const }];
    expect([isDueNow(due, T("16:59")), isDueNow(due, T("17:00"))]).toEqual([false, true]);
  });
  it("names the giver of each dose, and nobody when none is recorded", () => {
    const m = med({ administered_by: "Ann Lee, RN" });
    const repeats = [{ id: "r", medication_order_id: "m1", given_at: at("18:00"), given_by: null }];
    expect(givenBy(m, repeats, T("10:00"))).toBe("Ann Lee, RN");
    expect(givenBy(m, repeats, T("18:00"))).toBeNull();
    expect(["Ann Lee, RN, BSN", "Dr. Ravi Shah", null].map(initials)).toEqual(["AL", "RS", ""]);
  });
  it("says the last dose and the next, and calls none the last when later ones may be missing", () => {
    expect(doseSummary(med(), T("12:00"), ctx)).toBe("Last 10:00 · Next 18:00");
    expect(doseSummary(med(), T("12:00"), { ...ctx, repeats: null })).toBe("Given 10:00");
    expect(doseSummary(med({ status: "HELD_SAFETY_REVIEW" }), T("12:00"), ctx)).toBe(
      "Held for safety review",
    );
    expect(doseSummary(med(), T("12:00"), { ...ctx, alerts: [alert({ drug: "Cefepime" })] })).toBe(
      "Last 10:00",
    );
  });
});

it("names a critical result once", () => {
  const task = (test_name: string, result_text: string) =>
    buildTasks({
      meds: [],
      repeats: [],
      alerts: [],
      labs: [],
      imaging: [],
      criticals: [
        { result_id: "1", result_kind: "lab", test_name, result_text, resulted_at: at("08:00") },
      ] as unknown as Parameters<typeof buildTasks>[0]["criticals"],
      now: T("08:10"),
      discharged: false,
    })[0].title;
  expect(task("Potassium", "Potassium: 6.9")).toBe("Acknowledge critical result: Potassium: 6.9");
  expect(task("Potassium", "6.9")).toBe("Acknowledge critical result: Potassium 6.9");
});
