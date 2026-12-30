import { describe, expect, it } from "vitest";
import { dayHours, minuteOfDay, placeDay, slotTime } from "@/lib/day-grid";

const DAY = "2026-12-21";
const visit = (id: string, start: string, end: string) => ({
  id,
  start_time: `${DAY}T${start}:00.000Z`,
  end_time: `${DAY}T${end}:00.000Z`,
});
const places = (...v: ReturnType<typeof visit>[]) =>
  Object.fromEntries(placeDay(v, DAY).map((p) => [p.item.id, `${p.lane + 1}/${p.lanes}`]));

describe("the day grid", () => {
  it("shows a clinic day, and more when something is booked outside it", () => {
    expect(dayHours([], DAY)).toEqual({ from: 480, to: 1080 });
    expect(dayHours([visit("a", "06:20", "06:50"), visit("b", "22:45", "23:15")], DAY)).toEqual({
      from: 360,
      to: 1440,
    });
  });

  it("keeps a visit past midnight inside its day", () => {
    expect(minuteOfDay("2026-12-22T00:30:00.000Z", DAY)).toBe(1440);
    expect(minuteOfDay("2026-12-20T23:30:00.000Z", DAY)).toBe(0);
  });

  it("puts visits at the same time side by side, and the next one back at full width", () => {
    expect(
      places(
        visit("a", "10:00", "11:00"),
        visit("b", "10:15", "10:30"),
        visit("c", "10:30", "11:15"),
        visit("d", "11:15", "11:45"),
      ),
    ).toEqual({ a: "1/2", b: "2/2", c: "2/2", d: "1/1" });
  });

  it("gives a visit without a length one slot", () => {
    const [p] = placeDay([visit("a", "10:00", "10:00")], DAY);
    expect(p.end - p.start).toBe(15);
  });

  it("turns a slot back into its time", () => {
    expect(slotTime(DAY, 9 * 60 + 15)).toBe("2026-12-21T09:15:00.000Z");
  });
});
