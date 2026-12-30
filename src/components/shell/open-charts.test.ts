import { describe, expect, it } from "vitest";
import { addOpenChart, MAX_OPEN_CHARTS } from "./open-charts";

const p = (n: number, name = `Patient ${n}`) => ({
  mrn: `MRN-${n}`,
  name,
  dob: null,
  facility: null,
});

describe("open charts", () => {
  it("keep the order they were opened in", () => {
    const list = [p(1), p(2), p(1, "New name")].reduce(addOpenChart, []);
    expect(list.map((x) => x.name)).toEqual(["New name", "Patient 2"]);
  });

  it("close the oldest when there are too many", () => {
    const list = Array.from({ length: MAX_OPEN_CHARTS + 1 }, (_, i) => p(i)).reduce(
      addOpenChart,
      [],
    );
    expect(list).toHaveLength(MAX_OPEN_CHARTS);
    expect(list[0].mrn).toBe("MRN-1");
  });
});
