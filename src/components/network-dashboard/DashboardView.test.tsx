import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardView, type ViewProps } from "./DashboardView";
import { fixtureCensus, fixtureCompleted, fixtureFlow, fixtureNow } from "./fixtures";
import { fixtureOrders, fixtureQuality, fixtureRevenue, fixtureTerminology } from "./fixtures-p2";
import type { Filters } from "./store";

const ALL: Filters = { view: "info", page: "exec", win: 24, fac: null, dept: null, payer: null };
const noop = () => {};
const view = (filters: Partial<Filters> = {}, props: Partial<ViewProps> = {}): ReactElement => (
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
    theme="light"
    onTheme={noop}
    {...props}
  />
);
const html = (el: ReactElement) => renderToStaticMarkup(el);
const charts = (filters: Partial<Filters> = {}, props: Partial<ViewProps> = {}) =>
  html(view({ view: "visuals", ...filters }, props));
/** Visible text of the KPI card with this label. */
const kpi = (out: string, label: string) => {
  const at = out.indexOf(`aria-label="${label}"`);
  expect(at, `KPI "${label}"`).toBeGreaterThan(-1);
  return out
    .slice(at, out.indexOf("<svg", at))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
};

describe("Executive overview", () => {
  const out = html(view());
  it("shows the headline figures, each with its window", () => {
    expect(out).toContain("85%");
    expect(out).toContain("85 of 100 beds, 15 not occupied");
    expect(kpi(out, "Admissions, last 24h")).toContain("308");
    expect(kpi(out, "Discharges, last 24h")).toContain("306");
    expect(kpi(out, "Billed, last 24h")).toContain("$331.0K");
    expect(out).toContain('aria-label="Open receivables, now"');
    expect(out).not.toMatch(/48h|All time/);
  });
  it("shows every visual, with a table behind the charts", () => {
    for (const t of [
      "Census by facility",
      "Needs attention",
      "Admissions by department",
      "When patients arrive",
      "Facility scorecard",
    ])
      expect(out).toContain(
        `<h2 class="text-[max(0.84375rem,11px)] font-semibold leading-snug">${t}</h2>`,
      );
    for (const t of ["Bed occupancy", "Census by facility", "When patients arrive"])
      expect(charts()).toContain(`${t}, as a table`);
    expect(out).toContain("Census by facility, as a table");
    expect(out).toContain("updated 22:33 UTC");
    expect(out).toContain("Department is missing on 107 admissions");
    expect(out).toContain("62 alerts raised since 20:10 UTC.");
    expect(out).toContain("Per invoice");
    expect(out).not.toMatch(/per discharge/i);
  });
  it("recounts under a filter and says which visuals cannot honour it", () => {
    const f = html(view({ fac: ["city"], dept: "Cardiology", win: 12 }));
    expect(kpi(f, "Admissions, last 12h")).not.toContain("308");
    expect(kpi(f, "Bed occupancy, now")).toContain("admitted, matching the filters");
    expect(charts({ fac: ["city"], dept: "Cardiology", win: 12 })).toContain(
      "admitted patients match the filters",
    );
    expect(f).toContain("Facility filter only");
    expect(f).toContain("Clear filters");
  });
});

describe("Capacity and flow", () => {
  const out = html(view({ page: "flow" }));
  const visual = charts({ page: "flow" });
  it("shows the figures of the mockup", () => {
    expect(kpi(out, "Net flow, last 24h")).toContain("+2");
    expect(kpi(out, "Beds free, now")).toContain("13");
    expect(kpi(out, "Booked, next 24h")).toContain("66");
    expect(kpi(out, "Returning patients, last 24h")).toContain("23%");
  });
  it("shows every visual and each facility's specialty", () => {
    for (const t of [
      "Admissions and discharges by hour",
      "Hours since admission",
      "Bed board",
      "Who is in the beds",
      "Patient records retired per day",
    ])
      expect(visual).toContain(`aria-label="${t}"`);
    expect(visual).toContain("City General Infirmary: 19 occupied, 1 in turnover, 0 free");
    expect(visual).toContain("Cardiology and cardiac surgery");
  });
});

describe("Quality and safety", () => {
  const out = html(view({ page: "quality" }));
  it("shows the figures of the mockup", () => {
    expect(kpi(out, "Safety alerts")).toContain("62 since 20:10 UTC");
    expect(kpi(out, "Medications stopped")).toContain("14 by a safety alert, since 20:10 UTC");
    expect(kpi(out, "Care gaps found")).toContain("5 since 20:10 UTC; ");
    expect(kpi(out, "Critical lab results")).toContain("10");
    expect(kpi(out, "Unspecified diagnosis")).toContain("57%");
    expect(kpi(out, "Unspecified diagnosis")).toContain("173 of 306 invoices");
  });
  it("shows every visual, and facilities as filters", () => {
    for (const t of [
      "Alerts by rule",
      "Where alerts fire",
      "Condition cohorts",
      "Order sets and care gaps suggested",
      "Unspecified diagnosis rate",
    ])
      expect(out).toContain(`aria-label="${t}"`);
    expect(out).toContain('aria-label="City General Infirmary. Filter the page"');
    expect(out).toContain("Care gap: no anticoagulant (AF)");
  });
  it("honours department and payer as well as facility", () => {
    const f = html(view({ page: "quality", fac: ["memorial"] }));
    expect(kpi(f, "Safety alerts")).toContain("29");
    const d = html(view({ page: "quality", dept: "Cardiology" }));
    expect(kpi(d, "Safety alerts")).not.toContain("62");
    expect(charts({ page: "quality", dept: "Cardiology" })).not.toContain("Facility filter only");
  });
  it("counts every waiting alert, also one older than 24 hours, unless a filter needs the events", () => {
    const now = {
      ...fixtureNow,
      alerts: fixtureNow.alerts.map((a) => ({ ...a, open: 7 })),
    };
    const q = (f: Partial<Filters>) =>
      kpi(html(view({ page: "quality", ...f }, { now })), "Waiting for review, now");
    expect(q({})).toContain("35 usually decided");
    expect(q({ fac: ["city"], win: 6 })).toContain("7 usually decided");
    expect(q({ payer: "Aetna" })).toContain("raised in the last 24 hours");
  });
  it("says how many value sets the cohort list leaves out", () => {
    const row = fixtureQuality.cohorts[0];
    const cohorts = Array.from({ length: 18 }, (_, i) => ({ ...row, k: `Set ${i}`, n: 18 - i }));
    const quality = { data: { ...fixtureQuality, cohorts } };
    expect(charts({ page: "quality" }, { quality })).toContain(
      "Top 12 of 18. Admitted patients matched",
    );
    // the table has them all
    expect(html(view({ page: "quality" }, { quality }))).toContain("Set 17");
    expect(out).not.toMatch(/Top \d+ of/);
  });
  it("names the feed when a source is empty", () => {
    const empty = {
      as_of: fixtureNow.as_of,
      since: { alert: null, cds: null, lab: null },
      rows: [],
      cohorts: [],
    };
    const e = html(view({ page: "quality" }, { quality: { data: empty } }));
    expect(e).toContain("The safety alerts engine writes one when a rule matches");
    expect(e).toContain("no lab result recorded yet");
    expect(e).not.toMatch(/NaN|Infinity|undefined/);
  });
});

describe("Orders and results", () => {
  const out = html(view({ page: "orders" }));
  it("shows the figures of the mockup", () => {
    expect(kpi(out, "Medication orders")).toContain("565");
    expect(kpi(out, "Lab orders")).toContain("202 since 20:10 UTC");
    expect(kpi(out, "Imaging orders")).toContain("167");
    expect(kpi(out, "Medication, order to given")).toContain("2.0 min");
    expect(kpi(out, "Critical results")).toContain("10 5% of lab results");
    expect(charts({ page: "orders" })).toContain("City General Infirmary, 38 results, 6 critical");
    for (const t of ["Imaging by modality", "Most ordered labs", "Most ordered medications"])
      expect(out).toContain(`aria-label="${t}"`);
  });
  it("tags the medians, which no filter can change", () => {
    const f = html(view({ page: "orders", fac: ["city"] }));
    expect(kpi(f, "Medication, order to given")).toContain("Network only");
    expect(kpi(f, "Imaging, order to report")).toContain("Network only");
  });
  it("closes the lists with Other and shows results without a known flag", () => {
    const fac = "City General Infirmary";
    const items = Array.from({ length: 12 }, (_, i) => ({
      t: "med" as const,
      k: i ? `Drug ${i}` : "Other",
      fac,
      n6: 0,
      n12: 0,
      n24: 20 - i,
    }));
    const rows = [{ h: 0, fac, dept: "Cardiology", payer: "Aetna", normal: 3, unflagged: 1 }];
    const orders = { data: { ...fixtureOrders, items, rows } };
    const e = charts({ page: "orders" }, { orders });
    expect(e).toContain("Top 10, all others together as Other.");
    expect(e).toMatch(/<th scope="row"[^>]*>Other<\/th><td[^>]*>29<\/td>/); // 20 and Drug 11
    expect(e).toContain("No known flag");
    expect(e).toContain("City General Infirmary, 4 results");
    const all = html(view({ page: "orders" }, { orders }));
    expect(all).toContain("Drug 11");
    expect(all).toMatch(/No known <span[^>]*>flag/);
    for (const o of [out, charts({ page: "orders" })]) expect(o).not.toContain("No known");
  });
  it("shows a clean empty state while the lab tables are empty", () => {
    const e = html(
      view(
        { page: "orders" },
        {
          orders: {
            data: { ...fixtureOrders, since: { lab: null }, rows: [], items: [], median_secs: {} },
          },
        },
      ),
    );
    expect(e).toContain("Results appear when the lab simulator reports an order");
    expect(e).not.toMatch(/NaN|Infinity|undefined/);
  });
});

describe("Revenue cycle", () => {
  const out = html(view({ page: "revenue" }));
  it("shows the figures of the mockup", () => {
    expect(kpi(out, "Billed, last 24h")).toContain("$331.0K");
    expect(kpi(out, "Invoices, last 24h")).toContain("306");
    expect(kpi(out, "Average invoice")).toContain("$1,082");
    expect(kpi(out, "Collected, last 24h")).toContain("$318.4K");
    expect(kpi(out, "Issue to payment")).toContain("3.1 hours");
    const visual = charts({ page: "revenue" });
    expect(visual).toContain("How the bill builds up, as a table");
    expect(visual).toMatch(
      /<th scope="row"[^>]*>Total<\/th><td[^>]*>\$331\.0K<\/td><td[^>]*>100%<\/td>/,
    );
    expect(visual).toContain("Kaiser Permanente, $61.9K billed. Filter the page");
    expect(visual).toContain("Neurosurgery, $1,586 average invoice");
  });
  it("takes the automatic share from the window of the payments", () => {
    const paid = fixtureRevenue.paid.map((p) => ({ ...p, n6: 10, auto6: 5 }));
    const note = (rows: object[]) =>
      kpi(
        html(
          view(
            { page: "revenue", win: 6 },
            { revenue: { data: { ...fixtureRevenue, paid: rows as typeof paid } } },
          ),
        ),
        "Collected, last 6h",
      );
    expect(note(paid)).toContain("50 payments, 50% automatic");
    // before the migration only the 24-hour share exists: say nothing rather than mix the two
    expect(note(paid.map((p) => ({ ...p, auto6: undefined })))).not.toContain("automatic");
    expect(kpi(out, "Issue to payment")).toContain("Network only");
  });
  it("says which visuals ignore a payer filter", () => {
    const f = html(view({ page: "revenue", payer: "Aetna" }));
    expect(f).toContain("Facility filter only");
    expect(kpi(f, "Collected, last 24h")).toContain("All departments and payers");
  });
});

describe("Terminology intelligence", () => {
  const out = html(view({ page: "terms" }));
  const visual = charts({ page: "terms" });
  it("shows how far the library has got", () => {
    expect(kpi(out, "Published value sets")).toContain("24");
    expect(kpi(out, "Read by an engine")).toContain("20 of 24");
    expect(kpi(out, "Bound to a consumer")).toContain("24 of 24");
    expect(kpi(out, "With a configured use")).toContain(
      "54 uses of 13 kinds, 13 waiting for a set",
    );
    expect(kpi(out, "Waiting for a steward")).toContain("206");
    expect(kpi(out, "In the authoring pipeline")).toContain(
      "29 packets; 28 finished, 31 withdrawn or rejected",
    );
    expect(visual).toContain("Top 14 of 20. Times an engine read the set");
    expect(out).toContain("care gaps by rule, since");
    expect(kpi(out, "Retired sets")).toContain("4");
    expect(kpi(out, "Audit findings open")).toContain("0");
  });
  it("shows the pipeline, what fired, and what waits for a set", () => {
    for (const t of [
      "Which value sets are working",
      "What they are used for",
      "What the value sets triggered",
      "Authoring pipeline",
      "Requests by status",
    ])
      expect(visual).toContain(`aria-label="${t}"`);
    for (const t of [
      "What they are used for",
      "What the value sets triggered",
      "Uses waiting for a value set",
      "Authoring pipeline",
      "Requests by status",
      "Check before retiring",
      "Every value set",
    ])
      expect(out).toContain(`aria-label="${t}"`);
    expect(out).toContain("To author");
    expect(visual).toContain("Waiting for a value set: No ACE inhibitor or ARB (heart failure)");
    // never read, yet 17 alerts name it: the page must not suggest retiring it
    expect(out).toContain("In use: 17 alerts named it, ");
  });
  it("replaces the filter bar, which cannot apply", () => {
    expect(out).toContain("facility and time filters do not apply");
    expect(out).not.toContain('aria-label="Time window"');
  });
  it("copes with an empty library", () => {
    const data = {
      as_of: fixtureNow.as_of,
      tracking_since: null,
      requests_since: null,
      sets: [],
      uses: [],
      waiting: [],
      rules: [],
      packets: [],
      requests: [],
      findings: [],
    };
    const e = charts({ page: "terms" }, { terms: { data } });
    expect(e).toContain("No read recorded yet");
    expect(html(view({ page: "terms" }, { terms: { data } }))).not.toMatch(
      /NaN|Infinity|undefined/,
    );
    expect(e).not.toMatch(/NaN|Infinity|undefined/);
  });
});

describe("Facility compare", () => {
  it("compares the facility in the filter, or the first one", () => {
    expect(html(view({ page: "compare" }))).toContain("Memorial Hospital against the network");
    const out = html(view({ page: "compare", fac: ["city"] }));
    expect(out).toContain("City General Infirmary against the network");
    expect(charts({ page: "compare", fac: ["city"] })).toContain(
      "City General Infirmary: 95% occupied, 58% past target. Compare it",
    );
    expect(out).toContain("Facility average");
    expect(out).toContain("Alerts, since 20:10 UTC");
    expect(out).toContain('aria-label="Time window"');
    expect(out).not.toContain('aria-label="Facilities"');
  });
});

describe("states", () => {
  it.each([
    ["quality", "nd_quality_cube"],
    ["orders", "nd_orders_cube"],
    ["revenue", "nd_revenue_cube"],
    ["terms", "nd_terminology"],
  ] as const)("%s: loading, failed and stale", (page, source) => {
    const only = (load: object) => html(view({ page }, { [page]: load }));
    expect(only({})).toContain('aria-busy="true"');
    const failed = only({ failed: true });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(source);
    const data = { quality: fixtureQuality, orders: fixtureOrders, revenue: fixtureRevenue };
    const stale = only({ failed: true, data: { ...data, terms: fixtureTerminology }[page] });
    expect(stale).toContain("Could not refresh the");
    expect(stale).not.toContain('role="alert"');
  });
  it.each(["quality", "orders", "revenue", "compare"] as const)(
    "%s explains an empty selection",
    (page) => {
      for (const v of ["info", "visuals"] as const)
        expect(html(view({ page, view: v, dept: "Dermatology", win: 6 }))).not.toMatch(
          /NaN|Infinity|undefined/,
        );
    },
  );
  it("shows placeholders on the first load", () => {
    const out = html(view({}, { now: undefined, flow: undefined }));
    expect(out).toContain('aria-busy="true"');
    expect(out).not.toContain("undefined");
  });
  it("offers a retry when nothing could be loaded", () => {
    const out = html(view({}, { now: undefined, failed: true }));
    expect(out).toContain('role="alert"');
    expect(out).toContain("Try again");
  });
  it("keeps the last good data after a failed refresh and shows its age", () => {
    const out = html(view({}, { failed: true }));
    expect(out).toContain("Could not refresh. Showing data from 22:33 UTC");
    expect(kpi(out, "Admissions, last 24h")).toContain("308");
  });
  it("explains an empty result", () => {
    const out = html(view({ dept: "Dermatology" }));
    expect(out).toContain("Nothing matches these filters");
    expect(out).not.toMatch(/NaN|Infinity|undefined/);
    expect(html(view({ page: "flow", dept: "Dermatology" }))).not.toMatch(/NaN|Infinity|undefined/);
  });
  it("marks tabs and pressed filters for assistive technology", () => {
    const out = html(view({ page: "flow", fac: ["srik"] }));
    expect(out).toMatch(/id="nd-tab-flow"[^>]*aria-selected="true"/);
    expect(out).toMatch(/title="Srik Health Clinic" aria-pressed="true"/);
  });
});
