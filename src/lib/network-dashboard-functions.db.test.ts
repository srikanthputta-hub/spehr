// @vitest-environment node
/** Runs the real dashboard functions migration in PGlite against a small network with hand-countable events. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  NETWORK_METRICS_SCHEMA,
  NETWORK_METRICS_SEED,
} from "./test-support/network-metrics-harness";

const sql = (f: string) => readFileSync(resolve(__dirname, "../../supabase/migrations", f), "utf8");
const FUNCTIONS = sql("20261221140000_network_dashboard_functions.sql");

let db: PGlite;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (expr: string): Promise<any> =>
  (await db.query<{ r: unknown }>(`select ${expr} r`)).rows[0].r;
const sum = (rows: Record<string, number>[], k: string) =>
  rows.reduce((n, r) => n + Number(r[k] ?? 0), 0);

describe("network dashboard functions", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec("set time zone 'UTC'");
    await db.exec(NETWORK_METRICS_SCHEMA);
    await db.exec(NETWORK_METRICS_SEED);
    await db.exec(sql("20261221130000_network_metrics_snapshots.sql"));
    await db.exec(FUNCTIONS);
    await db.exec(FUNCTIONS);
    await db.exec("set role anon"); // everything below runs as the app does
  }, 60_000);
  afterAll(() => db.close());

  it("nd_now: beds, census, receivables, alerts and bookings", async () => {
    const now = await call("nd_now()");
    expect(now.beds).toContainEqual({ fac: "Alpha", total: 5, occupied: 2, turnover: 1 });
    expect(sum(now.census, "n")).toBe(3);
    expect(sum(now.census, "late")).toBe(1);
    expect(now.census).toContainEqual(
      expect.objectContaining({ fac: "Beta", dept: "Not recorded" }),
    );
    expect(now.ar).toEqual([{ fac: "Alpha", n: 2, amt: 350.5 }]);
    expect(now.alerts).toContainEqual({ fac: "Alpha", open: 1, raised_24h: 1 });
    expect(now.alerts).toContainEqual({ fac: "Beta", open: 0, raised_24h: 1 });
    expect(now.booked_24h).toEqual([{ fac: "Alpha", n: 1 }]);
  });

  it("nd_flow_cube: totals match the tables, old rows stay out, zeros are omitted", async () => {
    const { rows } = await call("nd_flow_cube(24)");
    expect(
      ["adm", "recall", "dis", "inv", "billed", "r69", "los_sum"].map((k) => sum(rows, k)),
    ).toEqual([6, 2, 3, 3, 750.5, 1, 22]);
    expect(rows.every((r: object) => !Object.values(r).includes(null))).toBe(true);
    expect(sum((await call("nd_flow_cube(5)")).rows, "adm")).toBe(2);
    // asking for a longer window than the data supports is capped, so OLD (160 hours) never appears
    expect(sum((await call("nd_flow_cube(9999)")).rows, "dis")).toBe(3);
  });

  it("nd_census_series: one value per hour mark, newest first, matching the census now", async () => {
    const { series } = await call("nd_census_series(28)");
    const alpha = series.find((s: { fac: string }) => s.fac === "Alpha");
    expect(alpha.n).toHaveLength(29);
    expect(alpha.n[0]).toBe(2);
    expect(Math.max(...alpha.n)).toBe(3);
    expect(series.find((s: { fac: string }) => s.fac === "Beta").n[0]).toBe(1);
  });

  it("nd_completed_per_day: finished days only", async () => {
    expect((await call("nd_completed_per_day(30)")).days).toEqual([
      { day: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), n: 4 },
    ]);
  });

  it("nd_patients: filters, order, paging and the row cap", async () => {
    const all = await call("nd_patients()");
    expect(all.total).toBe(3);
    expect(all.rows.map((r: { mrn: string }) => r.mrn)).toEqual(["A2", "B1", "A1"]);
    const alpha = await call("nd_patients(array['Alpha'], 'Cardiology', 'Aetna')");
    expect(alpha.rows.map((r: { mrn: string }) => r.mrn)).toEqual(["A1"]);
    expect((await call("nd_patients(null, 'Not recorded')")).total).toBe(1);
    const page = await call("nd_patients(null, null, null, 1, 1)");
    expect(page).toMatchObject({ total: 3, rows: [{ mrn: "B1" }] });
    expect((await call("nd_patients(array[]::text[])")).rows).toEqual([]);
  });
});
