import { describe, expect, it } from "vitest";
import { ORDER_FREQUENCIES } from "./drug-defaults";
import {
  buildDoses,
  buildSbar,
  buildTasks,
  criticalCounts,
  dischargeBlockers,
  dischargeChecks,
  dueState,
  orderStage,
  parseFrequency,
  readBackProblem,
  shiftStart,
  standingDone,
  toggleDose,
  type CriticalResult,
  type MedOrder,
  type SbarInput,
  type TaskEvent,
} from "./worklists";

const NOW = Date.parse("2026-12-22T20:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const critical = (over: Partial<CriticalResult> = {}): CriticalResult => ({
  result_kind: "lab",
  result_id: "r1",
  mrn: "M1",
  patient_name: "Ann Lee",
  room: "101-A",
  patient_status: "Admitted",
  facility_name: "Memorial Hospital",
  department: "Cardiology",
  test_name: "Troponin I",
  result_text: "2.93 ng/mL",
  reference_range: "<0.04",
  resulted_at: ago(10),
  ...over,
});
const order = (over: Partial<MedOrder> = {}): MedOrder => ({
  id: "o1",
  mrn: "M1",
  patient_mrn: "M1",
  medication_name: "Ceftriaxone",
  drug_name: null,
  dose: "1 g",
  route: "IV",
  frequency: "Q8H",
  status: "Approved",
  created_at: ago(30),
  administered_at: null,
  ...over,
});
const event = (over: Partial<TaskEvent> = {}): TaskEvent => ({
  id: "e",
  mrn: "M1",
  category: "discharge",
  task_key: "follow_up",
  event: "done",
  detail: null,
  actor: "Sarah Jenkins, RN",
  actor_role: "RN",
  created_at: ago(5),
  ...over,
});

describe("due times", () => {
  it("says Overdue in words, only once the time has passed", () => {
    expect(dueState(NOW, NOW)).toEqual({ overdue: false, label: "Due now" });
    expect(dueState(NOW + 12 * 60_000, NOW).label).toBe("Due in 12 min");
    expect(dueState(NOW - 65 * 60_000, NOW)).toEqual({
      overdue: true,
      label: "Overdue by 1 h 05 min",
    });
  });
  it("counts criticals overdue after 30 minutes, and discharged patients apart", () => {
    const list = [
      critical({ resulted_at: ago(30) }),
      critical({ resulted_at: ago(31) }),
      critical({ resulted_at: ago(500), patient_status: "Discharged" }),
    ];
    expect(criticalCounts(list, NOW)).toEqual({ open: 2, overdue: 1, afterDischarge: 1 });
  });
});

describe("read-back", () => {
  it("must repeat the laboratory value", () => {
    expect(readBackProblem(critical(), "  ")).toMatch(/Enter/);
    expect(readBackProblem(critical(), "Troponin for Ann Lee, noted")).toMatch(/2\.93/);
    expect(readBackProblem(critical(), "Troponin 29.3")).toMatch(/2\.93/);
    expect(readBackProblem(critical(), "Ann Lee, troponin 2.93")).toBeNull();
    expect(readBackProblem(critical({ result_text: "Positive" }), "culture positive")).toBeNull();
  });
  it("must repeat the value, not a number in the name of the test", () => {
    const r = critical({ result_text: "CO2 40 mmol/L" });
    expect(readBackProblem(r, "CO2 read back")).toMatch(/CO2 40/);
    expect(readBackProblem(r, "CO2 40")).toBeNull();
  });
  it("must repeat every critical value of a panel", () => {
    const r = critical({ result_text: "Potassium 6.9 mmol/L, Glucose 612 mg/dL" });
    expect(readBackProblem(r, "potassium 6.9")).toMatch(/\(Glucose 612 mg\/dL\)/);
    expect(readBackProblem(r, "potassium 6.9, glucose 612")).toBeNull();
  });
  it("must say the imaging finding", () => {
    const r = critical({ result_kind: "imaging", result_text: "Hemorrhage. Critical result." });
    expect(readBackProblem(r, "ok")).toMatch(/finding/);
    expect(readBackProblem(r, "left basal ganglia hemorrhage")).toBeNull();
  });
});

describe("medication due list", () => {
  const one = (o: Partial<MedOrder>, alerts: Parameters<typeof buildDoses>[1] = []) =>
    buildDoses([order(o)], alerts, [], NOW);

  it("times every frequency that can be ordered", () => {
    for (const f of ORDER_FREQUENCIES) expect(parseFrequency(f), f).not.toBeNull();
    expect(parseFrequency("Q6H PRN")).toEqual({ kind: "prn" });
    expect(parseFrequency("Q12H")).toEqual({ kind: "interval", hours: 12 });
    expect(parseFrequency("whenever")).toBeNull();
  });
  it("allows only verified orders; an unknown status is never givable", () => {
    expect(orderStage("Dispensed")).toBe("ready");
    expect(one({ status: "Approved" })[0]).toMatchObject({ blocked: null, group: "due" });
    for (const status of ["HELD_SAFETY_REVIEW", "REJECTED_SAFETY_ALERT", "Home Medication"])
      expect(one({ status })[0]).toMatchObject({
        blocked: expect.any(String),
        group: "not-for-administration",
        dueAt: null,
      });
    for (const status of ["ORDERED", "PENDING_PHARMACY", "something new", null])
      expect(one({ status })[0]).toMatchObject({
        blocked: "Waiting for pharmacist verification",
        group: "unverified",
      });
    expect(one({ status: "Discontinued" })).toEqual([]);
  });
  it("counts the next dose from the last one recorded", () => {
    const given = { status: "Administered", administered_at: ago(9 * 60) };
    expect(one(given)[0]).toMatchObject({
      kind: "repeat",
      dueAt: NOW - 60 * 60_000,
      blocked: null,
    });
    const after = buildDoses(
      [order(given)],
      [],
      [{ medication_order_id: "o1", given_at: ago(60) }],
      NOW,
    );
    expect(after[0]).toMatchObject({ group: "later", blocked: expect.stringMatching(/Too early/) });
  });
  it("has no repeat for a single dose, an infusion or a when-needed order", () => {
    for (const frequency of ["Once", "Infusion", "Q6H PRN"])
      expect(one({ frequency, status: "Administered", administered_at: ago(600) })).toEqual([]);
  });
  it("asks for nothing once an order is stopped or its last dose is given", () => {
    const given = { status: "Administered", administered_at: ago(9 * 60) };
    expect(one({ ...given, stopped_at: ago(60) })).toEqual([]);
    expect(one({ stopped_at: ago(5) })).toEqual([]);
    expect(one({ ...given, duration: "1 dose" })).toEqual([]);
    expect(one({ ...given, duration: "2 doses" })).toHaveLength(1);
  });
  it("records doses together only for one patient", () => {
    const [a] = one({ id: "a" });
    const [b] = one({ id: "b" });
    const [other] = one({ id: "c", mrn: "M2", patient_mrn: "M2" });
    expect(toggleDose([a], b)).toEqual([a, b]);
    expect(toggleDose([a, b], a)).toEqual([b]);
    expect(toggleDose([a, b], other)).toEqual([other]);
  });
  it("shows a dose it cannot time instead of dropping it", () => {
    expect(one({ status: "Administered" })[0].blocked).toMatch(/not recorded/);
    expect(
      one({ status: "Administered", administered_at: ago(600), frequency: "odd" })[0].blocked,
    ).toMatch(/cannot|not one/);
  });
  it("stops repeat doses when a safety alert is open or was upheld", () => {
    const given = { status: "Administered", administered_at: ago(9 * 60) };
    const alert = { mrn: "M1", medication_order_id: "o1", drug: "Ceftriaxone" };
    expect(one(given, [{ ...alert, status: "Pending Review" }])[0].blocked).toMatch(/Safety/);
    expect(one(given, [{ ...alert, status: "Rejected" }])[0].blocked).toMatch(/Safety/);
    expect(one(given, [{ ...alert, status: "Overridden" }])[0].blocked).toBeNull();
    // An alert with no order is matched by patient and drug.
    expect(
      one({}, [{ ...alert, medication_order_id: null, status: "Pending Review" }])[0].blocked,
    ).toMatch(/Safety/);
  });
});

describe("tasks", () => {
  it("lets the latest event decide, and ignores an earlier stay", () => {
    const done = event({ created_at: ago(20) });
    const undone = event({ event: "undone", created_at: ago(10) });
    expect(standingDone([done], "M1", "follow_up", ago(60))).toBe(done);
    expect(standingDone([undone, done], "M1", "follow_up", ago(60))).toBeNull();
    expect(standingDone([done], "M1", "follow_up", ago(15))).toBeNull();
    expect(standingDone([done], "M2", "follow_up", null)).toBeNull();
  });
  it("starts shifts at 07:00 and 19:00 UTC", () => {
    const at = (t: string) => new Date(shiftStart(Date.parse(t))).toISOString();
    expect(at("2026-12-22T20:00:00Z")).toBe("2026-12-22T19:00:00.000Z");
    expect(at("2026-12-22T07:00:00Z")).toBe("2026-12-22T07:00:00.000Z");
    expect(at("2026-12-22T03:00:00Z")).toBe("2026-12-21T19:00:00.000Z");
  });
  it("asks for a per-shift task again on the next shift", () => {
    const build = (now: number, events: TaskEvent[]) =>
      buildTasks({
        patients: [{ mrn: "M1", admission_time: ago(300) }],
        rules: new Map([
          ["M1", [{ key: "fall", label: "Fall precautions", dueHint: "Every shift: check" }]],
        ]),
        events,
        specimens: [],
        rapidResponses: [],
        now,
      });
    const first = build(NOW, [])[0];
    expect(new Date(first.dueAt!).toISOString()).toBe("2026-12-22T21:00:00.000Z");
    const done = event({ category: "nursing", task_key: first.key });
    expect(build(NOW, [done])[0].done).toBe(done);
    expect(build(NOW + 12 * 3_600_000, [done])[0].done).toBeNull();
  });
  it("puts done tasks last and cannot tick off an uncollected specimen", () => {
    const rows = buildTasks({
      patients: [],
      rules: new Map(),
      events: [],
      specimens: [{ id: "s", patient_mrn: "M1", test_type: "CBC", created_at: ago(90) }],
      rapidResponses: [{ id: "a", mrn: "M1", trigger_reason: "NEWS2 7", created_at: ago(80) }],
      now: NOW,
    });
    expect(rows.map((r) => r.canMarkDone)).toEqual([false, false]);
  });
});

describe("discharge checks", () => {
  const all = ["medication_reconciliation", "pending_results", "follow_up", "instructions"].map(
    (task_key) => event({ task_key }),
  );
  it("needs all four and no open critical result", () => {
    expect(dischargeBlockers(dischargeChecks(all, "M1", ago(60)), 0)).toEqual([]);
    expect(dischargeBlockers(dischargeChecks(all, "M1", ago(60)), 2)[0]).toBe(
      "2 critical results are not acknowledged",
    );
    expect(dischargeBlockers(dischargeChecks(all.slice(1), "M1", ago(60)), 0)).toEqual([
      "Medication reconciliation done: not recorded",
    ]);
  });
  it("does not accept the checks of an earlier stay", () => {
    expect(dischargeBlockers(dischargeChecks(all, "M1", ago(1)), 0)).toHaveLength(4);
  });
});

describe("handoff", () => {
  const base: SbarInput = {
    age: 67,
    sex: "Female",
    complaint: "Chest pain",
    diagnosis: "NSTEMI",
    codeStatus: "DNR",
    history: null,
    allergies: "Penicillin (Hives)",
    admitted: "22 Dec 2026, 14:05 UTC",
    targetDischarge: null,
    vitals: { hr: 118, sys: 122, dia: 70, spo2: 97, rr: 16, tempF: 98.6, at: ago(0) },
    criticals: [],
    pendingResults: [],
    alerts: [],
    overdueDoses: [],
    heldOrders: [],
    openTasks: [],
  };
  it("states code status, allergies and abnormal vital signs in words", () => {
    const s = buildSbar(base);
    expect(s.situation).toContain("Code status: DNR");
    expect(s.background).toContain("Allergies: Penicillin (Hives)");
    expect(s.assessment[0]).toContain("Pulse 118 bpm (H)");
    expect(s.recommendation).toEqual(["Recheck Pulse"]);
  });
  it("puts unacknowledged critical results first and never invents work", () => {
    const s = buildSbar({
      ...base,
      criticals: [{ text: "Troponin I 2.93 ng/mL", due: dueState(NOW - 60_000, NOW) }],
      pendingResults: ["BNP"],
    });
    expect(s.recommendation[0]).toMatch(/critical result.*2\.93.*Overdue by 1 min/);
    expect(s.recommendation.at(-1)).toBe("Follow up pending: BNP");
    expect(buildSbar({ ...base, vitals: null }).recommendation).toEqual(["No open work recorded"]);
    expect(buildSbar({ ...base, vitals: null }).assessment[0]).toBe("Vital signs: no reading");
  });
});
