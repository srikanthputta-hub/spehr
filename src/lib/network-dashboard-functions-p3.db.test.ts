// @vitest-environment node
/** Runs the real phase 3 functions in PGlite on the real snapshot tables, filled by hand and by the capture job. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DimHistory, History } from "@/components/network-dashboard/history";
import {
  NETWORK_METRICS_SCHEMA,
  NETWORK_METRICS_SEED,
} from "./test-support/network-metrics-harness";

const sql = (f: string) =>
  readFileSync(resolve(__dirname, `../../supabase/migrations/${f}`), "utf8");

let db: PGlite;
const call = async <T>(expr: string): Promise<T> =>
  (await db.query<{ r: T }>(`select ${expr} r`)).rows[0].r;
/** One row per facility and hour, for hours `from` to `to` back (1 = the hour just ended). */
const hours = (from: number, to: number, extra = "") => `
  insert into network_metrics_hourly(bucket, facility_name, beds, occupied, census, overdue, ar_open, alerts_open,
      admissions, discharges, los_hours_sum, billed, approximate)
  select date_trunc('hour', now()) - i * interval '1 hour', f, 5, 2, 2, 1, i, 0, 1, 2, 12, 100.5, i > 24
    from generate_series(${to}, ${from}) i, (values ('Alpha'), ('Beta')) x(f) ${extra}`;

describe("network dashboard functions, phase 3", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec("set time zone 'UTC'");
    await db.exec(NETWORK_METRICS_SCHEMA);
    await db.exec(NETWORK_METRICS_SEED);
    await db.exec(sql("20261221130000_network_metrics_snapshots.sql"));
    const own = sql("20261222120000_network_dashboard_functions_p3.sql");
    await db.exec(own);
    await db.exec(own);
  }, 60_000);
  beforeEach(async () => {
    await db.exec(
      "reset role; delete from network_metrics_hourly; delete from network_metrics_daily_dim",
    );
  });
  afterAll(() => db.close());

  it("answers with an empty span when nothing is recorded", async () => {
    await db.exec("set role anon");
    const h = await call<History>("nd_history(7)");
    expect(h).toMatchObject({ days: 7, from: null, to: null, hours: 0, points: [], prior: [] });
    const d = await call<DimHistory>("nd_history_dims(7)");
    expect(d).toMatchObject({ first_day: null, days_covered: 0, rows: [] });
  });

  it("reports the short span it has, by the hour, and never fills it up", async () => {
    await db.exec(hours(27, 1, "where i <> 5") + "; set role anon");
    const h = await call<History>("nd_history(30)");
    expect(h).toMatchObject({ days: 30, step: 1, hours: 26, approx_hours: 3 });
    expect((Date.parse(h.to!) - Date.parse(h.from!)) / 3_600_000).toBe(27);
    expect(h.points).toHaveLength(52);
    expect(h.points[0]).toMatchObject({ fac: "Alpha", hrs: 1, census: 2, adm: 1, billed: 100.5 });
  });

  it("groups a full week by 6 hours on UTC marks, with the week before as comparison", async () => {
    await db.exec(hours(336, 1) + "; set role anon");
    const h = await call<History>("nd_history(7)");
    expect(h).toMatchObject({ step: 6, hours: 168 });
    expect(h.points.every((p) => new Date(p.t).getUTCHours() % 6 === 0)).toBe(true);
    const sum = (k: "adm" | "dis" | "hrs") => h.points.reduce((n, p) => n + p[k], 0);
    expect([sum("adm"), sum("dis"), sum("hrs")]).toEqual([336, 672, 336]);
    // the last value of the bucket, not an average: ar_open counts the hours back
    expect(h.points.at(-1)!.ar_open).toBe(1);
    expect(h.prior).toEqual([
      expect.objectContaining({ fac: "Alpha", hrs: 168, adm: 168 }),
      expect.objectContaining({ fac: "Beta", hrs: 168, adm: 168 }),
    ]);
  });

  it("groups a month by UTC day and caps the range at 30 days", async () => {
    await db.exec(hours(800, 1) + "; set role anon");
    const h = await call<History>("nd_history(5000)");
    expect(h).toMatchObject({ days: 30, step: 24, hours: 720 });
    expect(h.points.length).toBeLessThanOrEqual(62);
  });

  it("reads what the capture job writes", async () => {
    await db.exec("select nd_backfill_hours(24); set role anon");
    const h = await call<History>("nd_history(7)");
    expect(h).toMatchObject({ hours: 24, approx_hours: 24, step: 1 });
    expect(h.points.reduce((n, p) => n + p.dis, 0)).toBe(3);
  });

  it("adds up finished days by dimension and leaves today and older days out", async () => {
    await db.exec(`
      insert into network_metrics_daily_dim(day, facility_name, dim, key, metric, value)
      select (now() at time zone 'UTC')::date - i, 'Alpha', 'payer', 'Aetna', m, v
        from (values (0), (1), (3), (7), (8)) d(i), (values ('admissions', 2), ('billed', 10.5)) x(m, v);
      set role anon`);
    const d = await call<DimHistory>("nd_history_dims(7)");
    expect(d.days_covered).toBe(3);
    expect(d.rows).toEqual([
      { dim: "payer", key: "Aetna", fac: "Alpha", m: { admissions: 6, billed: 31.5 } },
    ]);
  });
});
