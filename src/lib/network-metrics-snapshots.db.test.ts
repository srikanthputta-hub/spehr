// @vitest-environment node
/** Runs the real snapshot migration in PGlite: totals, one-time state, idempotency, purge safety and grants. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  NETWORK_METRICS_SCHEMA,
  NETWORK_METRICS_SEED,
} from "./test-support/network-metrics-harness";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261221130000_network_metrics_snapshots.sql"),
  "utf8",
);

type Row = Record<string, unknown>;
let db: PGlite;
const q = async (sql: string) => (await db.query<Row>(sql)).rows;
const one = async (sql: string) => (await q(sql))[0];
const hour = (ago: number, fac: string) =>
  one(`select *, billed::float8 b, los_hours_sum::float8 los, ar_open::float8 ar from network_metrics_hourly
        where bucket = date_trunc('hour', now()) - interval '${ago} hours' and facility_name = '${fac}'`);

describe("network metrics snapshots", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec("set time zone 'UTC'");
    await db.exec(NETWORK_METRICS_SCHEMA);
    await db.exec(NETWORK_METRICS_SEED);
    await db.exec(MIGRATION);
  }, 60_000);
  afterAll(() => db.close());

  it("backfills 24 hours per facility, disabled profiles included, flagged approximate", async () => {
    expect(
      await one(
        "select count(*)::int n, count(distinct bucket)::int h, bool_and(approximate) a from network_metrics_hourly",
      ),
    ).toEqual({ n: 48, h: 24, a: true });
  });

  it("counts the events of an hour, and nothing from other hours", async () => {
    expect(await hour(1, "Alpha")).toMatchObject({
      admissions: 1,
      recalls: 1,
      discharges: 1,
      los: 8,
      invoices: 1,
      b: 250.5,
      unspecified_dx: 0,
      med_orders: 3,
      lab_critical: 1,
      alerts: 1,
    });
    expect(await hour(2, "Alpha")).toMatchObject({
      admissions: 0,
      discharges: 1,
      b: 100,
      unspecified_dx: 1,
    });
    expect(
      await one(`select sum(admissions)::int a, sum(discharges)::int d, sum(billed)::float8 b,
                        sum(collected)::float8 c from network_metrics_hourly`),
    ).toEqual({ a: 6, d: 3, b: 750.5, c: 400 });
  });

  it("reconstructs census, overdue, receivables and open alerts at the end of an hour", async () => {
    // end of bucket -3 is two hours ago: A2, A3, A4 are in a bed; A3 and A4 were due three hours ago
    expect(await hour(3, "Alpha")).toMatchObject({
      census: 3,
      occupied: 3,
      overdue: 2,
      ar: 0,
      turnover: null,
    });
    expect(await hour(1, "Alpha")).toMatchObject({
      census: 2,
      overdue: 1,
      ar: 350.5,
      alerts_open: 1,
    });
    expect(await hour(12, "Beta")).toMatchObject({ census: 0, ar: 400 });
    expect(await hour(11, "Beta")).toMatchObject({ ar: 0 });
  });

  it("reads live state for the hour just ended when no row exists yet", async () => {
    await q(
      "delete from network_metrics_hourly where bucket >= date_trunc('hour', now()) - interval '2 hours'",
    );
    await q("select nd_capture_hour()");
    expect(await hour(1, "Alpha")).toMatchObject({
      approximate: false,
      beds: 5,
      occupied: 2,
      turnover: 1,
      census: 2,
      overdue: 1,
    });
    expect(await hour(2, "Alpha")).toMatchObject({ approximate: true, discharges: 1 });
  });

  it("is idempotent: a re-run adds no rows, refreshes totals and keeps the captured state", async () => {
    await q(`insert into medication_orders(facility_name, created_at)
             values ('Alpha', date_trunc('hour', now()) - interval '20 min')`);
    await q("update patients set status = 'Discharged' where mrn = 'A1'");
    await q("select nd_capture_hour()");
    await q("select nd_capture_hour()");
    expect(await hour(1, "Alpha")).toMatchObject({ med_orders: 4, census: 2, approximate: false });
    await db.exec(MIGRATION);
    expect(await one("select count(*)::int n from network_metrics_hourly")).toEqual({ n: 48 });
    expect(await hour(1, "Alpha")).toMatchObject({ approximate: false });
    expect(await one("select count(*)::int n from cron.job")).toEqual({ n: 2 });
  });

  it("keeps history after the live rows are purged", async () => {
    const before = await one("select sum(admissions)::int a from network_metrics_hourly");
    await db.exec(`begin; delete from patients where admission_time < now() - interval '5 hours';
                   select nd_backfill_hours(24); select nd_capture_hour();`);
    expect(await one("select sum(admissions)::int a from network_metrics_hourly")).toEqual(before);
    await db.exec("rollback");
  });

  it("captures a day by dimension, matching direct counts, and replaces it on a re-run", async () => {
    // The live guard only accepts days the purge has not touched (28 hours); widen it so the test runs at any time.
    const fn = MIGRATION.slice(
      MIGRATION.indexOf("CREATE OR REPLACE FUNCTION public.nd_capture_day"),
      MIGRATION.indexOf("-- Internal: only the owner"),
    ).replace("interval '28 hours'", "interval '72 hours'");
    await db.exec(`begin; ${fn}`);
    await q("select nd_capture_day()");
    await db.exec(`insert into network_metrics_daily_dim values
      ((now() at time zone 'UTC')::date - 1, 'Alpha', 'department', 'Stale', 'admissions', 9)`);
    await q("select nd_capture_day()");
    const day = "date_trunc('day', now()) - interval '1 day'";
    const direct = await one(`select
      (select count(*) from patients where admission_time >= ${day} and admission_time < date_trunc('day', now()))::int a,
      (select count(*) from patients where discharge_time >= ${day} and discharge_time < date_trunc('day', now()))::int d`);
    for (const dim of ["department", "payer"]) {
      expect(
        await one(`select coalesce(sum(value) filter (where metric = 'admissions'), 0)::int a,
          coalesce(sum(value) filter (where metric = 'discharges'), 0)::int d
          from network_metrics_daily_dim where dim = '${dim}'`),
      ).toEqual(direct);
    }
    expect(
      await one(`select (select coalesce(sum(value), 0)::float8 from network_metrics_daily_dim where dim = 'charge_category')
        = (select coalesce(sum(total), 0)::float8 from fhir_invoices where issued_at >= ${day}
             and issued_at < date_trunc('day', now())) ok`),
    ).toEqual({ ok: true });
    await db.exec("rollback");
  });

  it("refuses unfinished days and days the purge has already reduced", async () => {
    expect(await one("select nd_capture_day((now() at time zone 'UTC')::date) n")).toEqual({
      n: 0,
    });
    expect(await one("select nd_capture_day((now() at time zone 'UTC')::date - 5) n")).toEqual({
      n: 0,
    });
  });

  it("lets the app roles read the tables but not write them or run the jobs", async () => {
    await db.exec("set role anon");
    expect(await one("select count(*)::int n from network_metrics_hourly")).toEqual({ n: 48 });
    await expect(q("delete from network_metrics_hourly")).rejects.toThrow(/permission denied/);
    await expect(q("select nd_capture_hour()")).rejects.toThrow(/permission denied/);
    await expect(q("select nd_backfill_hours(24)")).rejects.toThrow(/permission denied/);
    await db.exec("reset role");
  });
});
