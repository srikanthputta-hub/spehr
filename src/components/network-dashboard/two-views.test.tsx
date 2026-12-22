import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DASHBOARD_PAGES,
  parseNetworkSearch,
  type DashboardPage,
  type DashboardWindow,
} from "@/lib/network-dashboard-search";
import { parseSystemAdminSearch } from "@/lib/system-admin-search";
import { DashboardView, type ViewProps } from "./DashboardView";
import { fixtureCensus, fixtureCompleted, fixtureFlow, fixtureNow } from "./fixtures";
import { fixtureOrders, fixtureQuality, fixtureRevenue, fixtureTerminology } from "./fixtures-p2";
import { fixtureDims, fixtureHistory7 } from "./fixtures-p3";
import { filterReducer, filtersFromSearch, filtersToSearch, type Filters } from "./store";
import { arrange, isText, sortValue } from "./table-sort";
import { initialFilters, parseViews, sameView, serializeViews, viewUrl, withView } from "./views";

const INFO: Filters = {
  view: "info",
  page: "exec",
  win: 24,
  fac: null,
  dept: null,
  payer: null,
};
const VISUALS: Filters = { ...INFO, view: "visuals" };
const row = {
  fac: "Memorial Hospital",
  room: "12",
  dept: "Cardiology",
  payer: "Aetna",
  hrs: 7.25,
};
const patients = {
  data: {
    as_of: fixtureNow.as_of,
    total: 85,
    rows: [
      { ...row, mrn: "MRN-1", name: "Late Example", late: true },
      { ...row, mrn: "MRN-2", name: "Early Example", late: false },
    ],
  },
};
const noop = () => {};
const html = (f: Partial<Filters>, props: Partial<ViewProps> = {}) =>
  renderToStaticMarkup(
    <DashboardView
      now={fixtureNow}
      flow={fixtureFlow}
      census={fixtureCensus}
      completed={fixtureCompleted}
      filters={{ ...INFO, ...f }}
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
      patients={patients}
      theme="light"
      onTheme={noop}
      {...props}
    />,
  );
const cards = (out: string) =>
  [...out.matchAll(/<section id="([^"]+)"[^>]*aria-label="([^"]+)"/g)].map((m) => ({
    id: m[1],
    title: m[2],
  }));
const screens = DASHBOARD_PAGES.flatMap((page) =>
  ([24, "7d"] as const).filter((w) => w === 24 || page !== "terms").map((w) => [page, w]),
) as [DashboardPage, DashboardWindow][];

describe("view in the URL", () => {
  it("reads both views, falls back to Information, and drops anything else", () => {
    expect(filtersFromSearch({}).view).toBe("info");
    expect(filtersFromSearch({ view: "visuals" }).view).toBe("visuals");
    expect(filtersFromSearch({ view: "info" }).view).toBe("info");
    expect(filtersFromSearch({ view: "attention" }).view).toBe("info");
    expect(parseNetworkSearch({ view: "<b>" }).view).toBeUndefined();
  });
  it("round-trips, and a link from before the split opens Information", () => {
    for (const f of [INFO, VISUALS, { ...VISUALS, page: "flow", win: "7d" } as Filters])
      expect(filtersFromSearch(filtersToSearch(f))).toEqual(f);
    expect(filtersFromSearch({ page: "flow", win: 6 })).toEqual({ ...INFO, page: "flow", win: 6 });
  });
  it("lives beside the dictionary's own view parameter on System Admin", () => {
    expect(parseSystemAdminSearch({ tab: "analytics", view: "visuals", page: "flow" })).toEqual({
      tab: "analytics",
      view: "visuals",
      page: "flow",
    });
    expect(parseSystemAdminSearch({ tab: "dictionary", view: "visuals" })).toEqual({
      tab: "dictionary",
    });
    expect(parseSystemAdminSearch({ view: "attention" }).tab).toBe("dictionary");
  });
  it("switches without touching page or filters", () => {
    const at: Filters = { ...INFO, page: "orders", win: 6, fac: ["city"], dept: "Oncology" };
    const over = filterReducer(at, { type: "view", view: "visuals" });
    expect(over).toEqual({ ...at, view: "visuals" });
    expect(filterReducer(over, { type: "page", page: "flow" }).view).toBe("visuals");
    expect(filterReducer(over, { type: "clear" }).view).toBe("visuals");
  });
});

describe("view in saved views and links", () => {
  it("round-trips through storage", () => {
    const back = parseViews(serializeViews(withView(withView([], "a", VISUALS), "b", INFO)));
    expect(back.map((v) => filtersFromSearch(v.search))).toEqual([VISUALS, INFO]);
    expect(sameView(VISUALS, INFO)).toBe(false);
  });
  it("opens a view saved before the split in Information", () => {
    const old = JSON.stringify({ v: 1, views: [{ name: "x", search: { page: "revenue" } }] });
    expect(filtersFromSearch(parseViews(old)[0].search)).toEqual({ ...INFO, page: "revenue" });
  });
  it.each(["https://x.test/analytics?view=visuals", "https://x.test/system-admin?tab=analytics"])(
    "always names the view in a shared link: %s",
    (href) => {
      for (const f of [INFO, VISUALS]) {
        const params = Object.fromEntries(new URL(viewUrl(href, f)).searchParams);
        expect(params.view).toBe(f.view);
        // whatever the reader used last
        expect(initialFilters(params, JSON.stringify({ view: "visuals", page: "flow" }))).toEqual(
          f,
        );
      }
    },
  );
  it("remembers the last view", () => {
    expect(initialFilters({}, JSON.stringify(filtersToSearch(VISUALS)))).toEqual(VISUALS);
  });
});

describe("two dashboards", () => {
  it("has one switch above the same seven pages", () => {
    for (const view of ["info", "visuals"] as const) {
      const out = html({ view });
      expect(out.indexOf('aria-label="Dashboard view"')).toBeLessThan(
        out.indexOf('aria-label="Dashboard pages"'),
      );
      expect(out.match(/role="tab"/g)).toHaveLength(7);
      expect(out).toMatch(
        view === "info"
          ? /aria-pressed="true"[^>]*>(<svg.*?<\/svg>)Information/
          : /aria-pressed="true"[^>]*>(<svg.*?<\/svg>)Visuals/,
      );
      expect(out).toContain('aria-label="Time window"');
    }
  });
  it.each(screens)("%s, %s: Information has figures and tables, no chart", (page, win) => {
    const out = html({ page, win });
    expect(out).not.toMatch(/recharts|open the table in Information/);
    for (const c of cards(out)) expect(out).toContain(`aria-label="Download CSV: ${c.title}"`);
    if (page !== "compare") expect(out).toContain('aria-label="Key figures"');
  });
  it.each(screens)("%s, %s: every chart opens a table that exists", (page, win) => {
    const out = html({ view: "visuals", page, win });
    expect(out).not.toContain('aria-label="Key figures"');
    const links = [...out.matchAll(/data-opens="([^"]+)"/g)].map((m) => m[1]);
    expect(links).toHaveLength(cards(out).length);
    const tables = cards(html({ page, win })).map((c) => c.id);
    for (const id of links) expect(tables).toContain(id);
    for (const all of [tables, cards(out).map((c) => c.id)])
      expect(new Set(all).size).toBe(all.length);
  });
  it("shows charts on the wall whatever view it was opened from", () => {
    const out = html({ page: "flow" }, { wall: { root: null, zoom: 1, onExit: noop } });
    expect(out).toContain("City General Infirmary: 19 occupied");
    expect(out).not.toMatch(/data-opens|Key figures|Dashboard view/);
  });
  it("lists the patients past target discharge by name, on Capacity and flow only", () => {
    const out = html({ page: "flow" });
    expect(out).toContain('href="/patient/MRN-1"');
    expect(out).toContain("First 1 of 51.");
    expect(out).not.toContain("Early Example");
    expect(html({ page: "flow" }, { patients: { failed: true } })).toContain(
      "The patient list could not be loaded",
    );
    expect(html({ view: "visuals", page: "flow" })).not.toContain("Late Example");
  });
});

describe("table sorting", () => {
  it("reads figures the way they are shown", () => {
    expect(
      ["57%", "$1,082", "$331.0K", "8 of 16", "−3 pts", "-2.5", "n/a", "Aetna"].map((c) =>
        sortValue(c),
      ),
    ).toEqual([57, 1082, 331_000, 50, -3, -2.5, null, "Aetna"]);
    expect(sortValue({ value: 5, text: "$5" })).toBe(5);
    expect(sortValue("Watch", ["Act now", "Watch"])).toBe(1);
    expect(isText(["1%", "n/a", 3])).toBe(false);
    expect(isText(["Published", 3])).toBe(true);
  });
  it("sorts both ways, keeps blanks last, and filters on any cell", () => {
    const t = {
      head: ["Hour", "n", "Who"],
      rows: [
        ["23:00", 2, "Ann"],
        ["00:00", "n/a", "Bob"],
        ["01:00", 10, "Cid"],
      ],
    };
    expect(arrange(t, { sort: null })).toEqual([0, 1, 2]);
    expect(arrange(t, { sort: { col: 1, desc: true } })).toEqual([2, 0, 1]);
    expect(arrange(t, { sort: { col: 1, desc: false } })).toEqual([0, 2, 1]);
    // hours across midnight have an order the text does not show
    expect(arrange(t, { sort: { col: 0, desc: true }, sequence: true })).toEqual([2, 1, 0]);
    expect(arrange(t, { sort: null, query: " bo " })).toEqual([1]);
    expect(arrange(t, { sort: { col: 9, desc: true } })).toEqual([0, 1, 2]);
  });
});
