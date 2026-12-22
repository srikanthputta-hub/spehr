import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardView, type ViewProps } from "./DashboardView";
import { fixtureCensus, fixtureCompleted, fixtureFlow, fixtureNow } from "./fixtures";
import type { Filters } from "./store";

const ALL: Filters = { page: "exec", win: 24, fac: null, dept: null, payer: null };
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
    theme="light"
    onTheme={noop}
    {...props}
  />
);
const html = (el: ReactElement) => renderToStaticMarkup(el);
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
      "Bed occupancy",
      "Census by facility",
      "Needs attention",
      "Admissions by department",
      "When patients arrive",
      "Facility scorecard",
    ])
      expect(out).toContain(`<h2 class="text-[13.5px] font-semibold leading-snug">${t}</h2>`);
    expect(out).toContain("Census by facility, as a table");
    expect(out).toContain("updated 22:33 UTC");
    expect(out).toContain("Department is missing on 107 admissions");
  });
  it("recounts under a filter and says which visuals cannot honour it", () => {
    const f = html(view({ fac: ["city"], dept: "Cardiology", win: 12 }));
    expect(kpi(f, "Admissions, last 12h")).not.toContain("308");
    expect(f).toContain("admitted patients match the filters");
    expect(f).toContain("Facility filter only");
    expect(f).toContain("Clear filters");
  });
});

describe("Capacity and flow", () => {
  const out = html(view({ page: "flow" }));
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
      "Patients completed per day",
    ])
      expect(out).toContain(`aria-label="${t}"`);
    expect(out).toContain("City General Infirmary: 19 occupied, 1 in turnover, 0 free");
    expect(out).toContain("Cardiology and cardiac surgery");
  });
});

describe("states", () => {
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
