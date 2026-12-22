import { describe, expect, it } from "vitest";
import { parseNetworkSearch } from "@/lib/network-dashboard-search";
import { parseSystemAdminSearch } from "@/lib/system-admin-search";
import { FACILITY_NAMES } from "@/lib/facility-specialties";
import { fixtureCensus, fixtureFlow, fixtureNow } from "./fixtures";
import { dayLabel, hourMark, hourRange, int, pct, plural, usd, utcTime } from "./format";
import { FACILITIES } from "./tokens";
import {
  filterReducer,
  filtersFromSearch,
  filtersToSearch,
  type Filters,
  type LiveFilters,
} from "./store";
import { attentionItems, facilityLevel } from "./thresholds";
import {
  applyFilters,
  censusPoints,
  delta,
  facilityStats,
  facilityTotal,
  hourly,
  hoursInBed,
  inWindow,
  measure,
  ranked,
  total,
  type FacilityStats,
  type FlowRow,
} from "./selectors";

const ALL: LiveFilters = {
  view: "info",
  page: "exec",
  win: 24,
  fac: null,
  dept: null,
  payer: null,
};
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

describe("formatters", () => {
  it("formats counts, money and shares", () => {
    expect([
      int(1284),
      usd(1082.4),
      usd(331_040),
      usd(999_960),
      usd(1_100_000),
      usd(-12_500),
    ]).toEqual(["1,284", "$1,082", "$331.0K", "$1.00M", "$1.10M", "-$12.5K"]);
    expect([pct(51, 85), pct(0, 5), pct(1, 0)]).toEqual(["60%", "0%", "n/a"]);
    expect([plural(1, "bed"), plural(2, "facility", "facilities")]).toEqual([
      "1 bed",
      "2 facilities",
    ]);
  });
  it("labels times in UTC", () => {
    const at = "2026-12-22T00:33:10+00:00";
    expect(utcTime("2026-12-22T02:33:10+02:00")).toBe("00:33");
    expect([hourMark(at, 0), hourMark(at, 6)]).toEqual(["now", "18:33"]);
    expect(hourRange(at, 0)).toBe("23:33 to 00:33 UTC");
    expect(utcTime("junk")).toBe("");
    expect(dayLabel("2026-12-01")).toBe("1 Dec");
  });
});

describe("filters", () => {
  const run = (...a: Parameters<typeof filterReducer>[1][]) => a.reduce(filterReducer, ALL);

  it("facility multi-select: first click isolates, further clicks add and remove, all or none means all", () => {
    expect(run({ type: "toggleFacility", key: "county" }).fac).toEqual(["county"]);
    const two = run(
      { type: "toggleFacility", key: "county" },
      { type: "toggleFacility", key: "memorial" },
    );
    expect(two.fac).toEqual(["memorial", "county"]);
    expect(filterReducer(two, { type: "toggleFacility", key: "memorial" }).fac).toEqual(["county"]);
    expect(
      run({ type: "toggleFacility", key: "srik" }, { type: "toggleFacility", key: "srik" }).fac,
    ).toBeNull();
    expect(
      run(...FACILITIES.map((f) => ({ type: "toggleFacility" as const, key: f.key }))).fac,
    ).toBeNull();
  });
  it("cross-filter: the same click again clears", () => {
    expect(run({ type: "focusFacility", key: "city" }).fac).toEqual(["city"]);
    expect(
      run({ type: "focusFacility", key: "city" }, { type: "focusFacility", key: "city" }).fac,
    ).toBeNull();
    expect(
      run({ type: "dept", dept: "Oncology" }, { type: "dept", dept: "Oncology" }).dept,
    ).toBeNull();
    expect(run({ type: "payer", payer: "Aetna" }, { type: "payer", payer: "Cigna" }).payer).toBe(
      "Cigna",
    );
  });
  it("clear keeps the page and the time window", () => {
    expect(
      run(
        { type: "page", page: "flow" },
        { type: "window", win: 6 },
        { type: "dept", dept: "Oncology" },
        { type: "clear" },
      ),
    ).toEqual({ ...ALL, page: "flow", win: 6 });
  });
  it("round-trips through the URL and keeps a default link clean", () => {
    const f: Filters = {
      view: "visuals",
      page: "flow",
      win: 12,
      fac: ["memorial", "county"],
      dept: "General Surgery",
      payer: "Aetna",
    };
    expect(filtersFromSearch(filtersToSearch(f))).toEqual(f);
    expect(filtersToSearch(ALL)).toEqual({});
    const week: Filters = { ...ALL, win: "7d" };
    expect(filtersFromSearch(filtersToSearch(week))).toEqual(week);
  });
  it("drops junk from the URL, on both routes", () => {
    const junk = { page: "x", win: "999", fac: "nope,<b>", dept: "<script>", payer: 7 };
    expect(parseNetworkSearch(junk)).toEqual({});
    expect(parseNetworkSearch({ win: "12", fac: "srik,nope" })).toEqual({ win: 12, fac: "srik" });
    expect(parseSystemAdminSearch({ tab: "analytics", page: "flow", win: 6 })).toEqual({
      tab: "analytics",
      page: "flow",
      win: 6,
    });
    expect(parseSystemAdminSearch({ tab: "users", page: "flow", fac: "srik" })).toEqual({
      tab: "users",
    });
  });
});

describe("selectors", () => {
  const { rows } = fixtureFlow;

  it("knows every facility in the registry", () => {
    expect(FACILITIES.map((f) => f.name).sort()).toEqual([...FACILITY_NAMES].sort());
  });
  it("reproduces the approved mockup's totals", () => {
    expect([
      measure(rows, "adm"),
      measure(rows, "dis"),
      measure(rows, "billed"),
      measure(rows, "r69"),
    ]).toEqual([308, 306, 331_040, 173]);
  });

  const combos: LiveFilters[] = [
    ALL,
    { ...ALL, win: 6 },
    { ...ALL, fac: ["city"] },
    { ...ALL, fac: ["memorial", "srik"], payer: "Aetna", win: 12 },
    { ...ALL, dept: "Cardiology", payer: "Humana" },
  ];
  it.each(combos)("every chart adds up to the KPI: %o", (f) => {
    const sel = inWindow(applyFilters(rows, f), f.win);
    const kpi = measure(sel, "adm");
    expect(sum(hourly(sel, f.win, "adm"))).toBe(kpi);
    const dept = ranked(inWindow(applyFilters(rows, f, "dept"), f.win), "dept", "adm");
    expect(sum(dept.filter((b) => !f.dept || b.key === f.dept).map((b) => b.value))).toBe(kpi);
    const payer = ranked(inWindow(applyFilters(rows, f, "payer"), f.win), "payer", "adm");
    expect(sum(payer.filter((b) => !f.payer || b.key === f.payer).map((b) => b.value))).toBe(kpi);
    const cen = applyFilters(fixtureNow.census, f);
    expect(sum(hoursInBed(cen, f).map((b) => Number(b.total)))).toBe(total(cen, (r) => r.n));
  });
  it("puts Not recorded last whatever its size, and hours oldest first", () => {
    const dept = ranked(rows, "dept", "adm");
    expect(dept[dept.length - 1]).toEqual({ key: "Not recorded", value: 107 });
    expect(dept[0].value).toBeGreaterThanOrEqual(dept[1].value);
    expect(hourly([{ h: 0, fac: "", dept: "", payer: "", adm: 5 }], 3, "adm")).toEqual([0, 0, 5]);
  });
  it("returns empty results, not errors, when nothing matches", () => {
    const none = applyFilters(rows, { ...ALL, dept: "Dermatology" });
    expect(none).toEqual([]);
    expect(ranked(none, "payer", "adm")).toEqual([]);
    expect(delta(none, 24, "adm")).toBeNull();
    expect(censusPoints({ as_of: "", series: [] }, ALL)).toEqual([]);
  });
  it("compares equal periods and stays silent on small numbers", () => {
    const row = (h: number, adm: number, dis = 0, los_sum = 0): FlowRow => ({
      h,
      fac: "",
      dept: "",
      payer: "",
      adm,
      dis,
      los_sum,
    });
    expect(delta([row(1, 15), row(13, 10)], 24, "adm")).toEqual({ pct: 50, hours: 12 });
    expect(delta([row(1, 15), row(8, 10), row(20, 99)], 6, "adm")).toEqual({ pct: 50, hours: 6 });
    expect(delta([row(1, 15), row(13, 9)], 24, "adm")).toBeNull();
    // an average is compared as an average: 6 h against 5 h
    expect(delta([row(1, 0, 10, 60), row(13, 0, 20, 100)], 24, "los_sum", "dis")).toEqual({
      pct: 20,
      hours: 12,
    });
  });
  it("draws the census oldest to newest, for the selected facilities only", () => {
    const p = censusPoints(fixtureCensus, { ...ALL, fac: ["memorial"] });
    expect(p).toHaveLength(29);
    expect(p[28]).toEqual({ h: 0, memorial: 19, total: 19 });
    expect(censusPoints(fixtureCensus, ALL)[28].total).toBe(85);
  });
  it("sums facility-only sources over the selected facilities", () => {
    expect(facilityTotal(fixtureNow.ar, ALL, (r) => r.n)).toBe(42);
    expect(facilityTotal(fixtureNow.ar, { ...ALL, fac: ["jude"] }, (r) => r.amt)).toBe(14_613);
  });
});

describe("thresholds", () => {
  const stats = facilityStats(fixtureNow, fixtureFlow, 24);
  const by = (k: string) => stats.find((s) => s.key === k)!;
  const level = (p: Partial<FacilityStats>) =>
    facilityLevel({ ...by("jude"), occupancy: 0, lateShare: 0, ...p });

  it("applies the owner's limits: over 80% past target, or 95% occupied", () => {
    expect(level({ lateShare: 0.8 })).toBe("watch");
    expect(level({ lateShare: 0.81 })).toBe("act");
    expect(level({ occupancy: 0.95 })).toBe("act");
    expect(level({ occupancy: 0.94 })).toBe("watch");
    expect(level({ occupancy: 0.89, lateShare: 0.55 })).toBe("steady");
  });
  it("flags the same facilities as the mockup", () => {
    expect(stats.map((s) => [s.key, facilityLevel(s)])).toEqual([
      ["memorial", "act"],
      ["city", "act"],
      ["jude", "watch"],
      ["county", "act"],
      ["srik", "watch"],
    ]);
  });
  it("lists the most urgent first and links to the patients behind it", () => {
    const items = attentionItems(stats, { open: 1, raised: 62 }, 24);
    expect(items.map((i) => i.level)).toEqual(
      [...items.map((i) => i.level)].sort(
        (a, b) => ["act", "watch", "steady"].indexOf(a) - ["act", "watch", "steady"].indexOf(b),
      ),
    );
    expect(items[0]).toMatchObject({
      title: "County Health Pavilion: 15 of 17 patients past target discharge",
      go: { to: "patients", fac: ["county"] },
    });
    expect(items.map((i) => i.title)).toContain("57% of invoices carry an unspecified diagnosis");
  });
  it("copes with an empty network", () => {
    const empty = facilityStats(
      { ...fixtureNow, beds: [], census: [] },
      { as_of: "", rows: [] },
      24,
    );
    expect(attentionItems(empty, { open: 0, raised: 0 }, 24).map((i) => i.title)).toEqual([
      "No safety alerts",
    ]);
  });
});
