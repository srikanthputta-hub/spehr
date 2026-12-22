import { describe, expect, it } from "vitest";
import { DASHBOARD_PAGES } from "@/lib/network-dashboard-search";
import { fixtureFlow, fixtureNow } from "./fixtures";
import { fixtureOrders, fixtureRevenue, fixtureTerminology } from "./fixtures-p2";
import { filtersFromSearch, filtersToSearch, type Filters, type LiveFilters } from "./store";
import { niceTicks } from "./charts/finance-charts";
import { facilityStats, measure, total } from "./selectors";
import {
  averageInvoice,
  billedByHour,
  billSteps,
  compareMeasures,
  coverage,
  duration,
  inFacilities,
  pipeline,
  rangeRows,
  ruleLabel,
  setState,
  suggestionLabel,
  tally,
  terminologySummary,
  topOf,
  topWithOther,
  type ValueSet,
} from "./insights";

const ALL: LiveFilters = {
  view: "info",
  page: "exec",
  win: 24,
  fac: null,
  dept: null,
  payer: null,
};

describe("page links", () => {
  it.each(DASHBOARD_PAGES)("%s survives the URL", (page) => {
    expect(filtersFromSearch(filtersToSearch({ ...ALL, page })).page).toBe(page);
  });
  it("drops an unknown page", () => {
    expect(filtersFromSearch({ page: "toString" }).page).toBe("exec");
  });
});

describe("labels", () => {
  it("names known rules and stays readable for new ones", () => {
    expect(ruleLabel("rule4-sepsis")).toBe("Sepsis");
    expect(ruleLabel("rule21-new-thing")).toBe("New thing");
    expect(suggestionLabel("care-gap:statin-diabetes")).toBe("Care gap: no statin (diabetes)");
    expect(suggestionLabel("brand-new_set")).toBe("Brand new set");
  });
  it("says what period a figure covers", () => {
    const now = "2026-12-22T09:00:00Z";
    expect(coverage("2026-12-21T20:10:00Z", now, 24)).toBe("since 20:10 UTC");
    expect(coverage("2026-12-21T20:10:00Z", now, 6)).toBe("last 6 hours");
    expect(coverage(null, now, 24)).toBeNull();
    expect(coverage(undefined, now, 24)).toBe("last 24 hours");
    expect([topOf(12, 18), topOf(5, 5)]).toEqual(["Top 12 of 18. ", ""]);
  });
  it("prints durations", () => {
    expect([duration(8.3), duration(120), duration(undefined)]).toEqual([
      { value: "8", unit: "sec" },
      { value: "2.0", unit: "min" },
      { value: "n/a" },
    ]);
  });
});

describe("aggregation", () => {
  it("tallies largest first with Not recorded last", () => {
    const rows = [
      { k: "Not recorded", n: 9 },
      { k: "a", n: 1 },
      { k: "b", n: 2 },
      { k: "a", n: 3 },
      { k: "zero", n: 0 },
    ];
    expect(
      tally(
        rows,
        (r) => r.k,
        (r) => r.n,
      ),
    ).toEqual([
      { key: "a", value: 4 },
      { key: "b", value: 2 },
      { key: "Not recorded", value: 9 },
    ]);
  });
  it("closes a most-ordered list with everything it leaves out", () => {
    const bars = [
      { key: "Other", value: 9 }, // the remainder the database already made
      { key: "a", value: 5 },
      { key: "b", value: 4 },
      { key: "c", value: 1 },
    ];
    expect(topWithOther(bars, 2)).toEqual([
      { key: "a", value: 5 },
      { key: "b", value: 4 },
      { key: "Other", value: 10 },
    ]);
    expect(topWithOther(bars.slice(1), 3)).toEqual(bars.slice(1));
    expect(topWithOther([])).toEqual([]);
  });
  it("bills by hour add up to billed, oldest first", () => {
    const p = billedByHour(fixtureFlow.rows, 24);
    expect(p).toHaveLength(24);
    expect([p[0].h, p[23].h]).toEqual([23, 0]);
    expect(p.reduce((n, x) => n + x.total, 0)).toBe(measure(fixtureFlow.rows, "billed"));
  });
  it.each([6, 12, 24] as const)("the waterfall for %ih ends at what was billed", (win) => {
    const steps = billSteps(fixtureRevenue.charges, win);
    const billed = measure(
      fixtureFlow.rows.filter((r) => r.h < win),
      "billed",
    );
    const last = steps[steps.length - 1];
    expect(last).toMatchObject({ label: "Total", start: 0, last: true });
    expect(last.value).toBeCloseTo(billed, 4);
    expect(steps[steps.length - 2].label).toBe("Tax"); // tax after the charges it is worked out from
    steps
      .slice(1, -1)
      .forEach((s, i) => expect(s.start).toBeCloseTo(steps[i].start + steps[i].value));
    expect(billSteps([], win)).toEqual([]);
  });
  it("leaves small departments out of the averages", () => {
    const row = (dept: string, inv: number, billed: number) => ({
      h: 0,
      fac: "",
      dept,
      payer: "",
      inv,
      billed,
    });
    expect(
      averageInvoice([row("A", 5, 500), row("B", 4, 9000), row("Not recorded", 50, 100)]),
    ).toEqual([{ key: "A", value: 100 }]);
  });
  it("limits facility-only sources to the filter", () => {
    const f = { ...ALL, fac: ["city" as const] };
    expect(total(inFacilities(fixtureRevenue.paid, f), (x) => x.n24)).toBe(62);
    const xr = fixtureOrders.items.filter((i) => i.k === "XR");
    expect(total(inFacilities(xr, ALL), (x) => x.n24)).toBe(98);
  });
});

describe("axis", () => {
  it("marks round steps up to the maximum", () => {
    expect(niceTicks(331_040)).toEqual([0, 100_000, 200_000, 300_000, 400_000]);
    expect(niceTicks(1_250)).toEqual([0, 250, 500, 750, 1000, 1250]);
    expect(niceTicks(0)).toEqual([0]);
  });
});

describe("terminology", () => {
  const set = (p: Partial<ValueSet>): ValueSet => ({
    ...fixtureTerminology.sets[0],
    reads: 0,
    alerts: 0,
    bound: 0,
    uses: 0,
    ...p,
  });
  it("tells a working set the counter missed from an unused one", () => {
    expect([
      setState(set({ reads: 1 })),
      setState(set({ alerts: 3, bound: 1 })),
      setState(set({ bound: 1 })),
      setState(set({})),
      setState(set({ reads: 9, status: "deprecated" })),
    ]).toEqual(["read", "firing", "bound", "unused", "retired"]);
  });
  it("counts retired sets apart, and a retired set's reads not at all", () => {
    expect(terminologySummary(fixtureTerminology)).toMatchObject({
      published: 24,
      retired: 4,
      read: 20,
      uses: 54,
      usesWaiting: 13,
      steward: 206,
      requests: 378,
      inPipeline: 29,
      finished: 28,
      leftPipeline: 31,
      findingsOpen: 0,
      findingsClosed: 34,
    });
  });
  it("keeps the pipeline in working order without empty stages", () => {
    expect(pipeline(fixtureTerminology.packets).map((b) => [b.key, b.value])).toEqual([
      ["draft", 15],
      ["needs_clinical_decision", 3],
      ["ready_to_author", 1],
      ["authoring_in_vsac", 10],
      ["imported", 19],
      ["bound", 9],
    ]);
  });
});

describe("facility compare", () => {
  const stats = facilityStats(fixtureNow, fixtureFlow, 24);
  const none = () => 0;
  it("places each facility between the lowest and the highest", () => {
    const [occ, late] = rangeRows(stats, compareMeasures(24, none, none), "city");
    expect(occ).toMatchObject({ value: "95%", diff: "+10 pts" });
    expect(late).toMatchObject({ value: "58%", diff: "−3 pts" });
    const bill = rangeRows(stats, compareMeasures(24, none, none), "city").find((r) =>
      r.label.startsWith("Billed"),
    )!;
    expect(bill.diff).toMatch(/^[+−]\d+%$/); // an amount keeps its percentage
    expect(occ.at.find((a) => a.key === "jude")!.x).toBe(0);
    expect(occ.at.find((a) => a.key === "city")!.x).toBe(1);
  });
  it("copes with equal values and with no data", () => {
    const rows = rangeRows(stats, compareMeasures(24, none, none), "city");
    expect(
      rows.find((r) => r.label === "Alerts, last 24 hours")!.at.every((a) => a.x === 0.5),
    ).toBe(true);
    const empty = rangeRows(
      facilityStats({ ...fixtureNow, beds: [], census: [] }, { as_of: "", rows: [] }, 24),
      compareMeasures(24, none, none),
      "city",
    );
    expect(empty[0]).toMatchObject({ at: [], value: "n/a", meanText: "n/a" });
    expect(JSON.stringify(empty)).not.toMatch(/NaN|null/);
  });
});
