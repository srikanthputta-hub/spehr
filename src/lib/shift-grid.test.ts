import { describe, expect, it } from "vitest";
import { buildShift } from "./shift-grid";
import { buildDoses, type MedOrder, type TaskRow } from "./worklists";

/** 22:00 in the shift that began at 19:00. */
const NOW = Date.parse("2026-12-21T22:00:00Z");
const at = (t: string) => `2026-12-21T${t}:00Z`;
const order = (over: Partial<MedOrder>): MedOrder => ({
  id: "o1",
  mrn: "M1",
  patient_mrn: "M1",
  medication_name: "Heparin",
  drug_name: null,
  dose: "5000 units",
  route: "SubQ",
  frequency: "Q4H",
  status: "Administered",
  created_at: at("10:00"),
  administered_at: at("15:30"),
  ...over,
});
const shift = (
  orders: MedOrder[],
  given = [] as Parameters<typeof buildDoses>[2],
  tasks: TaskRow[] = [],
) =>
  buildShift({
    mrns: ["M1"],
    orders,
    given,
    doses: buildDoses(orders, [], given, NOW),
    tasks,
    now: NOW,
  });
const cells = (g: ReturnType<typeof shift>) =>
  g.rows[0].hours.flatMap((list, h) => list.map((i) => `${(19 + h) % 24}h ${i.name} ${i.state}`));

describe("buildShift", () => {
  it("has the twelve hours of the shift", () => {
    const g = shift([]);
    expect(new Date(g.start).toISOString()).toBe("2026-12-21T19:00:00.000Z");
    expect(g.hours).toHaveLength(12);
  });
  it("keeps a late dose apart with its time, and puts the ones that follow at their hour", () => {
    const g = shift([order({})]);
    expect(g.rows[0].overdue.map((i) => [i.name, i.at])).toEqual([
      ["Heparin", Date.parse(at("19:30"))],
    ]);
    expect(cells(g)).toEqual(["23h Heparin due", "3h Heparin due"]);
  });
  it("shows what was given, and counts the next dose from it", () => {
    expect(
      cells(shift([order({})], [{ medication_order_id: "o1", given_at: at("20:10") }])),
    ).toEqual(["20h Heparin given", "0h Heparin due", "4h Heparin due"]);
  });
  it("keeps what was already overdue when the shift began", () => {
    const g = shift([order({ administered_at: at("08:00") })]);
    expect(g.rows[0].overdue.map((i) => i.state)).toEqual(["overdue"]);
  });
  it("never shows an order on hold as due, and leaves a rejected one out", () => {
    const g = shift([
      order({ id: "a", status: "HELD_SAFETY_REVIEW", administered_at: null }),
      order({ id: "b", status: "REJECTED_SAFETY_ALERT", administered_at: null }),
    ]);
    expect(cells(g)).toEqual([]);
    expect(g.rows[0].untimed.map((i) => i.state)).toEqual(["held"]);
  });
  it("puts a finished task at the hour it was done, and an open one with the late work", () => {
    const done = { created_at: at("21:05"), actor: "Sarah" } as TaskRow["done"];
    const task: TaskRow = {
      id: "t",
      mrn: "M1",
      key: "falls",
      label: "Fall risk check",
      hint: "",
      dueAt: Date.parse(at("21:00")),
      done,
      canMarkDone: true,
    };
    const g = shift([], [], [task, { ...task, id: "u", done: null }]);
    expect(cells(g)).toEqual(["21h Fall risk check done"]);
    expect(g.rows[0].overdue.map((i) => i.id)).toEqual(["u"]);
  });
});
