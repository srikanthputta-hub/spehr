import { describe, expect, it } from "vitest";
import { clinicalAlerts, worstSeverity } from "@/lib/clinical-alert";
import type { VitalsReading } from "@/lib/vitals";

const reading = (over: Partial<VitalsReading> = {}): VitalsReading => ({
  hr: 76,
  sys: 118,
  dia: 72,
  spo2: 98,
  rr: 16,
  tempF: 98.6,
  at: "2026-12-22T12:00:00Z",
  ...over,
});
const run = (o: Partial<Parameters<typeof clinicalAlerts>[0]> = {}) =>
  clinicalAlerts({ complaint: "Back pain", diagnosis: null, vitals: reading(), ...o });
const labels = (o: Parameters<typeof run>[0]) => run(o).map((a) => a.label);

describe("clinical alerts", () => {
  it("says nothing when nothing is known to be wrong, with or without vital signs", () => {
    expect(run()).toEqual([]);
    expect(run({ vitals: null })).toEqual([]);
    expect(worstSeverity([])).toBe("none");
  });

  it("returns every alert, sepsis, stroke, STEMI and an open critical result above fever", () => {
    const out = run({
      complaint: "Slurred speech",
      diagnosis: "Acute Ischemic Stroke with sepsis",
      vitals: reading({ tempF: 101.3, hr: 112 }),
      openCriticals: 1,
    });
    expect(out.map((a) => a.label)).toEqual([
      "Sepsis Watch",
      "Stroke Alert",
      "Critical result not acknowledged",
      "Tachycardia",
      "Fever",
    ]);
    expect(worstSeverity(out)).toBe("critical");
    expect(labels({ complaint: "Chest pain", diagnosis: "Inferior STEMI" })).toEqual([
      "Cath Lab Alert",
    ]);
  });

  it("counts the diagnosis as well as the complaint", () => {
    expect(labels({ complaint: "Weakness", diagnosis: "Stroke" })).toEqual(["Stroke Alert"]);
    expect(labels({ complaint: "Stroke symptoms", diagnosis: null })).toEqual(["Stroke Alert"]);
  });

  it("uses inpatient blood pressure limits, not the outpatient stages", () => {
    const bp = (sys: number, dia = 78) => run({ vitals: reading({ sys, dia }) });
    for (const [sys, dia] of [
      [134, 78],
      [150, 95],
      [160, 85],
      [90, 60],
    ])
      expect(bp(sys, dia)).toEqual([]);
    expect(bp(161)).toEqual([{ label: "High Blood Pressure", severity: "warning" }]);
    expect(bp(180)[0].severity).toBe("warning");
    expect(bp(181)).toEqual([{ label: "Hypertensive Crisis", severity: "critical" }]);
    expect(bp(89)).toEqual([{ label: "Hypotension", severity: "critical" }]);
  });

  it("keeps a coded alert once, without the emoji of its rule", () => {
    const coded = [
      { label: "🧠 Stroke Alert", severity: "warning" as const },
      { label: "🩸 Bleeding risk", severity: "warning" as const },
    ];
    expect(run({ diagnosis: "Stroke", coded })).toEqual([
      { label: "Stroke Alert", severity: "critical" },
      { label: "Bleeding risk", severity: "warning" },
    ]);
  });

  it("counts several critical results in one alert", () => {
    expect(labels({ openCriticals: 3 })).toEqual(["3 critical results not acknowledged"]);
  });
});
