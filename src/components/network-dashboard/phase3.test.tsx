import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DASHBOARD_PAGES,
  VIEW_MODES,
  type DashboardPage,
  type DashboardWindow,
} from "@/lib/network-dashboard-search";
import { DashboardView, type ViewProps } from "./DashboardView";
import { cellText, csvFileName, money, nodeText, toCsv } from "./export";
import { fixtureCensus, fixtureCompleted, fixtureFlow, fixtureNow } from "./fixtures";
import { fixtureOrders, fixtureQuality, fixtureRevenue, fixtureTerminology } from "./fixtures-p2";
import {
  fixtureDims,
  fixtureHistory7,
  fixtureHistoryShort,
  fixtureNoDims,
  makeHistory,
} from "./fixtures-p3";
import {
  axisLabel,
  bucketLabel,
  bucketTimes,
  byFacility,
  byMeasure,
  dimBars,
  dimRatio,
  dimsPeriod,
  facilityHistory,
  historyDelta,
  historyNotes,
  shareTrend,
  spanLabel,
  type History,
} from "./history";
import { DeltaNote, KpiCard } from "./KpiCard";
import { kpiTable } from "./KpiGroup";
import { total } from "./selectors";
import { filtersFromSearch, type Filters } from "./store";
import {
  initialFilters,
  MAX_VIEWS,
  parseViews,
  PRESETS,
  serializeViews,
  viewUrl,
  withView,
  type SavedView,
} from "./views";
import { nextStop, parseInterval, wallZoom } from "./wall";

const ALL: Filters = { view: "info", page: "exec", win: 24, fac: null, dept: null, payer: null };
const noop = () => {};
const html = (filters: Partial<Filters> = {}, props: Partial<ViewProps> = {}): string => {
  const el: ReactElement = (
    <DashboardView
      now={fixtureNow}
      flow={fixtureFlow}
      census={fixtureCensus}
      completed={fixtureCompleted}
      filters={{ ...ALL, ...filters }}
      dispatch={noop}
      onPatients={noop}
      onRetry={noop}
      onRetryPage={noop}
      onDictionary={noop}
      quality={{ data: fixtureQuality }}
      orders={{ data: fixtureOrders }}
      revenue={{ data: fixtureRevenue }}
      terms={{ data: fixtureTerminology }}
      history={{ data: fixtureHistory7 }}
      dims={{ data: fixtureDims }}
      theme="light"
      onTheme={noop}
      {...props}
    />
  );
  return renderToStaticMarkup(el);
};

describe("CSV", () => {
  it("quotes only what needs it and ends lines with CRLF", () => {
    expect(
      toCsv({
        head: ["Facility", "n"],
        rows: [
          ["Memorial", 3],
          ['The "City", General', 1.5],
          ["two\nlines", 0],
        ],
      }),
    ).toBe('Facility,n\r\nMemorial,3\r\n"The ""City"", General",1.5\r\n"two\nlines",0\r\n');
  });
  it("exports the number behind a rounded amount, and the table shows the rounded text", () => {
    expect(cellText(money(331_040.256))).toBe("$331.0K");
    expect(toCsv({ head: ["USD"], rows: [[money(331_040.256)]] })).toBe("USD\r\n331040.26\r\n");
  });
  it("defuses text a spreadsheet would run, and leaves signed figures alone", () => {
    const cells = ["=1+1", "@SUM(A1)", "-cmd", "+2", "-5%", "-$1.2K"];
    expect(toCsv({ head: ["x"], rows: cells.map((c) => [c]) })).toBe(
      "x\r\n'=1+1\r\n'@SUM(A1)\r\n'-cmd\r\n+2\r\n-5%\r\n-$1.2K\r\n",
    );
  });
  it("names the file after the card, window, filters and time of the data", () => {
    expect(
      csvFileName("Billed by payer", {
        parts: ["24h", "St. Jude", "General Surgery"],
        asOf: "2026-12-21T22:33:00.000Z",
      }),
    ).toBe("network_billed-by-payer_24h_st-jude_general-surgery_20261221T2233Z.csv");
    expect(csvFileName("Every value set", { parts: [] })).toBe("network_every-value-set.csv");
  });
  it("reads a KPI row the way a reader sees it", () => {
    expect(nodeText(<DeltaNote d={{ pct: 5, hours: 12 }} good="up" />)).toBe(
      "up 5% last 12h vs prior 12h",
    );
    const t = kpiTable([
      <KpiCard key="a" label="Stay" value="6.5" unit="hours" note="all" spark={[1, 2.345]} />,
      <KpiCard key="b" label="Free" value="13" />,
    ]);
    expect(t.head).toEqual(["Figure", "Value", "Unit", "Note", "Trend, oldest first"]);
    expect(t.rows).toEqual([
      ["Stay", "6.5", "hours", "all", "1 2.35"],
      ["Free", "13", "", "", ""],
    ]);
  });
});

describe("table view and download", () => {
  const cases: [DashboardPage, DashboardWindow][] = DASHBOARD_PAGES.flatMap((page) =>
    (["7d", 24] as const).filter((w) => w === 24 || page !== "terms").map((w) => [page, w]),
  ) as [DashboardPage, DashboardWindow][];
  it.each(cases)("%s, %s: every chart has both buttons and a table behind it", (page, win) => {
    const out = html({ view: "visuals", page, win });
    const cards = [...out.matchAll(/<section [^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(cards.length).toBeGreaterThan(1);
    for (const c of cards) {
      expect(out).toContain(`aria-label="View as table: ${c}"`);
      expect(out).toContain(`aria-label="Download CSV: ${c}"`);
      if (c !== "Key figures") expect(out).toContain(`${c}, as a table`);
    }
  });
  it("offers nothing to export while a card is empty", () => {
    const out = html({ dept: "Dermatology" });
    expect(out).not.toContain('aria-label="Download CSV: Admissions by payer"');
  });
});

describe("saved views", () => {
  const mine: Filters = {
    view: "visuals",
    page: "flow",
    win: "30d",
    fac: ["city", "jude"],
    dept: "General Surgery",
    payer: "Aetna",
  };
  it("round-trips through storage", () => {
    const views = withView([], "  My   view ", mine);
    expect(views[0].name).toBe("My view");
    const back = parseViews(serializeViews(views));
    expect(back).toEqual(views);
    expect(filtersFromSearch(back[0].search)).toEqual(mine);
  });
  it("survives anything storage holds", () => {
    for (const raw of [null, "", "{", "[]", "7", '{"views":5}', '{"views":[null,{"name":3}]}'])
      expect(parseViews(raw)).toEqual([]);
    const bad = JSON.stringify({ views: [{ name: "x", search: { page: "nope", dept: "<b>" } }] });
    expect(filtersFromSearch(parseViews(bad)[0].search)).toEqual(ALL);
  });
  it("replaces by name, refuses a blank name and stops at the limit", () => {
    const one = withView([], "A", ALL);
    const two = withView(one, "A", mine);
    expect(two).toHaveLength(1);
    expect(filtersFromSearch(two[0].search)).toEqual(mine);
    expect(withView(one, "  ", mine)).toBe(one);
    const full: SavedView[] = Array.from({ length: MAX_VIEWS }, (_, i) => ({
      name: `v${i}`,
      search: {},
    }));
    expect(withView(full, "one more", ALL)).toBe(full);
    expect(withView(full, "v3", mine)).toHaveLength(MAX_VIEWS);
  });
  it("builds a link that opens the same view, on both routes", () => {
    for (const href of [
      "https://x.test/system-admin?tab=analytics&page=orders&win=6#top",
      "https://x.test/analytics",
    ]) {
      const url = new URL(viewUrl(href, mine));
      const params = Object.fromEntries(url.searchParams);
      expect(params.tab).toBe(href.includes("system-admin") ? "analytics" : undefined);
      expect(filtersFromSearch(params)).toEqual(mine);
      expect(url.hash).toBe("");
    }
  });
  it("lets a link win over the remembered state, even a link to the plain overview", () => {
    const last = JSON.stringify({ page: "revenue", win: 6 });
    expect(initialFilters({}, last)).toEqual({ ...ALL, page: "revenue", win: 6 });
    expect(initialFilters({ fac: "srik" }, last)).toEqual({ ...ALL, fac: ["srik"] });
    const plain = Object.fromEntries(
      new URL(viewUrl("https://x.test/analytics", ALL)).searchParams,
    );
    expect(initialFilters(plain, last)).toEqual(ALL);
    for (const raw of [null, "{", "5"]) expect(initialFilters({}, raw)).toEqual(ALL);
  });
  it("ships presets that are valid views", () => {
    for (const p of PRESETS)
      expect(filtersFromSearch(withView([], p.name, p.filters)[0].search)).toEqual(p.filters);
  });
});

describe("wall display", () => {
  it("stops at the first card that is cut off, then moves on at the end", () => {
    const cards = [
      { top: 0, bottom: 300 },
      { top: 312, bottom: 700 },
      { top: 712, bottom: 1500 },
    ];
    expect(nextStop(cards, { at: 0, view: 600, max: 900 })).toBe(312);
    expect(nextStop(cards, { at: 312, view: 600, max: 900 })).toBe(712);
    // the last card is taller than the screen
    expect(nextStop(cards, { at: 712, view: 600, max: 900 })).toBe(900);
    expect(nextStop(cards, { at: 900, view: 600, max: 900 })).toBeNull();
    expect(nextStop([], { at: 0, view: 600, max: 0 })).toBeNull();
  });
  it("always gets to the end", () => {
    const cards = Array.from({ length: 30 }, (_, i) => ({ top: i * 90, bottom: i * 90 + 1000 }));
    let at = 0;
    let steps = 0;
    for (let to; (to = nextStop(cards, { at, view: 700, max: 2910 })) !== null; at = to)
      expect(++steps).toBeLessThan(50);
    expect(at).toBeGreaterThanOrEqual(2908);
  });
  it("enlarges with the screen and accepts only known intervals", () => {
    expect([390, 1280, 1920, 3840, 9000].map(wallZoom)).toEqual([1, 1, 1.5, 3, 3]);
    expect([null, "abc", "30", "7"].map(parseInterval)).toEqual([15, 15, 30, 15]);
  });
  it("replaces tabs, filters and buttons by its own bar", () => {
    const out = html(
      { page: "flow", fac: ["city"] },
      { wall: { root: null, zoom: 1.5, onExit: noop } },
    );
    expect(out).toContain("nd-wall fixed inset-0");
    expect(out).toContain("zoom:1.5");
    expect(out).toContain("24h, City General");
    for (const t of ["Pause", "Exit", "Time per screen", "Next page"]) expect(out).toContain(t);
    for (const t of ['role="tablist"', 'aria-label="Time window"', "Patients</button>"])
      expect(out).not.toContain(t);
  });
});

describe("history mappers", () => {
  const h7 = fixtureHistory7;
  it("states the span it really has", () => {
    expect(spanLabel(h7)).toBe("7 days");
    expect(historyNotes(h7)).toEqual([]);
    expect(spanLabel(fixtureHistoryShort)).toBe("27 hours");
    expect(spanLabel(makeHistory(30, 76, 6))).toBe("3 days 4 hours");
    expect(spanLabel(makeHistory(30, 72, 6))).toBe("3 days");
    const notes = historyNotes(fixtureHistoryShort).join(" ");
    expect(notes).toContain("Only 27 hours of the 7 days asked for are recorded");
    expect(notes).toContain("start at 26 Dec 21:00 UTC");
    expect(notes).toContain("24 hours were worked out afterwards");
  });
  it("reports missing hours and a stopped job", () => {
    const h: History = { ...h7, hours: 160, as_of: "2026-12-28T05:10:00.000Z" };
    const notes = historyNotes(h).join(" ");
    expect(notes).toContain("8 hours in between have no snapshot");
    expect(notes).toContain("The last snapshot is 5 hours old");
  });
  it("leaves a gap empty instead of drawing zero", () => {
    const gap = h7.points[5 * 4].t;
    const h: History = { ...h7, points: h7.points.filter((p) => p.t !== gap) };
    expect(bucketTimes(h)).toHaveLength(28);
    const at = byFacility(h, ALL, (p) => p.adm).find((p) => p.t === gap)!;
    expect(at.total).toBeNull();
    expect(Object.values(at.values)).toEqual([null, null, null, null, null]);
    expect(at.label).toContain("(no snapshot)");
  });
  it("adds up to the same totals in every shape", () => {
    const f: Filters = { ...ALL, fac: ["city", "srik"] };
    const facs = facilityHistory(h7).filter((x) => f.fac!.includes(x.key));
    const adm = total(facs, (x) => x.adm);
    expect(adm).toBeGreaterThan(0);
    expect(
      total(
        byFacility(h7, f, (p) => p.adm),
        (p) => p.total ?? 0,
      ),
    ).toBe(adm);
    expect(
      total(byMeasure(h7, f, { a: (p) => p.adm, d: (p) => p.dis }), (p) => p.values.a ?? 0),
    ).toBe(adm);
    expect(Object.keys(byFacility(h7, f, (p) => p.adm)[0].values)).toEqual(["city", "srik"]);
  });
  it("weighs averages by the hours in a bucket", () => {
    const base = { ...h7.points[0], fac: "Memorial Hospital", beds: 20, overdue: 0 };
    const h: History = {
      ...h7,
      points: [
        { ...base, t: "2026-12-21T00:00:00Z", hrs: 1, census: 20 },
        { ...base, t: "2026-12-21T06:00:00Z", hrs: 3, census: 12 },
      ],
    };
    expect(facilityHistory(h)[0].census).toBe(14);
    expect(facilityHistory(h)[1].census).toBe(0);
  });
  it("gives no share where there is nothing to divide by", () => {
    const h: History = { ...h7, points: h7.points.map((p) => ({ ...p, inv: 0 })) };
    expect(
      shareTrend(
        h,
        ALL,
        (p) => p.r69,
        (p) => p.inv,
      )[0].total,
    ).toBeNull();
  });
  it("compares only two complete periods", () => {
    expect(historyDelta(h7, ALL, "adm")).not.toBeNull();
    expect(historyDelta(fixtureHistoryShort, ALL, "adm")).toBeNull();
    const part = h7.prior.map((p, i) => (i ? p : { ...p, hrs: 100 }));
    expect(historyDelta({ ...h7, prior: part }, ALL, "adm")).toBeNull();
    expect(historyDelta({ ...h7, prior: part }, { ...ALL, fac: ["srik"] }, "adm")).not.toBeNull();
  });
  it("labels buckets and the axis", () => {
    expect(bucketLabel("2026-12-21T06:00:00Z", 6, 6)).toBe("21 Dec, 06:00 to 12:00 UTC");
    expect(bucketLabel("2026-12-21T06:00:00Z", 6, 3)).toContain("(3 of 6 hours)");
    expect(bucketLabel("2026-12-21T00:00:00Z", 24, 24)).toBe("21 Dec, UTC day");
    expect(axisLabel("2026-12-21T00:00:00Z", 6, 3, 28)).toBe("21 Dec");
    expect(axisLabel("2026-12-21T06:00:00Z", 6, 4, 28)).toBe("");
    expect(axisLabel("2026-12-21T06:00:00Z", 1, 4, 28)).toBe("06:00");
  });
  it("ranks the daily dimensions under the facility filter", () => {
    const all = dimBars(fixtureDims, ALL, "department", "admissions");
    expect(all[0].key).toBe("Cardiology");
    expect(all[all.length - 1].key).toBe("Not recorded");
    const one = dimBars(fixtureDims, { ...ALL, fac: ["city"] }, "department", "admissions");
    expect(one[0].value).toBeLessThan(all[0].value);
    const avg = dimRatio(fixtureDims, ALL, "department", "billed", "invoices");
    expect(avg.find((b) => b.key === "Cardiology")!.value).toBeCloseTo(1000);
    expect(avg.some((b) => b.key === "Not recorded")).toBe(false);
    expect(dimsPeriod(fixtureDims)).toBe("Finished UTC days, 21 Dec to 27 Dec (7 of 7)");
  });
});

describe("7 and 30-day pages", () => {
  it("offers both windows and says when history is short", () => {
    const out = html({ win: "7d" }, { history: { data: fixtureHistoryShort } });
    expect(out).toMatch(/aria-pressed="true"[^>]*>7 days/);
    expect(out).toContain("Only 27 hours of the 7 days asked for are recorded");
    expect(out).toContain("Admissions, 27 hours");
    expect(out).not.toContain("Admissions, 7 days");
    expect(out).toContain("No earlier 7 days to compare");
  });
  it.each(
    DASHBOARD_PAGES.filter((p) => p !== "terms").flatMap((p) =>
      VIEW_MODES.map((v) => [p, v] as const),
    ),
  )("%s, %s holds up at the edges", (page, view) => {
    const bare = html(
      { view, page, win: "30d", fac: ["srik"], dept: "Cardiology" },
      { history: { data: fixtureHistoryShort }, dims: { data: fixtureNoDims } },
    );
    expect(bare).not.toMatch(/NaN|Infinity|undefined/);
    expect(bare).toContain("Department and payer filters do not apply to history");
    const none: History = {
      ...fixtureHistory7,
      from: null,
      to: null,
      hours: 0,
      approx_hours: 0,
      points: [],
    };
    expect(html({ page, win: "7d" }, { history: { data: none } })).toContain(
      "No history recorded yet",
    );
    expect(html({ page, win: "7d" }, { history: {} })).toContain('aria-busy="true"');
    const failed = html({ page, win: "7d" }, { history: { failed: true } });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("nd_history");
  });
  it("explains empty daily cards", () => {
    const out = html({ win: "7d" }, { dims: { data: fixtureNoDims } });
    expect(out).toContain("No finished day is recorded yet");
    expect(html({ win: "7d" }, { dims: { failed: true } })).toContain("could not be loaded");
  });
  it("leaves the terminology page alone", () => {
    expect(html({ view: "visuals", page: "terms", win: "7d" })).toContain(
      "Which value sets are working",
    );
  });
});
