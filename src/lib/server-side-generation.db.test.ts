// @vitest-environment node
/**
 * Runs the real server-side generation migration in PGlite, and checks its SQL copies of the department router and the
 * lab catalog against the TypeScript the browser uses.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { templateForPresentation } from "./auto-doc-catalog";
import { DEPARTMENTS, PATIENT_COMPLAINTS, routeDepartment } from "./chief-complaints";
import { CLINICAL_SCENARIOS } from "./clinical-scenarios";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261222130000_server_side_generation.sql"),
  "utf8",
);

const SCHEMA = `
  create role anon; create role authenticated;
  create type provenance_origin as enum ('human','automation','system','unknown');
  create schema cron;
  create table cron.job(jobname text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$
    insert into cron.job values (n, s, c); select 1::bigint $$;
  create function cron.unschedule(n text) returns boolean language sql as $$
    delete from cron.job where jobname = n; select true $$;
  create table system_settings(id int primary key, automation_enabled boolean);
  create table patients(id uuid primary key default gen_random_uuid(), mrn text unique, name text, first_name text,
    last_name text, facility_name text, chief_complaint text, status text, assigned_department text,
    created_at timestamptz not null default now());
  create table lab_orders(id uuid primary key default gen_random_uuid(), patient_mrn text not null,
    patient_name text not null, facility_name text not null, requested_by text not null, test_type text not null,
    clinical_condition text, status text, ordered_by text, loinc_code text, loinc_display text, coding_source text,
    coded_at timestamptz, source text not null, created_by_type provenance_origin not null default 'human',
    collected_at timestamptz, resulted_at timestamptz, result_value text, results_data jsonb,
    created_at timestamptz not null default now());
  create unique index lab_orders_inflight_unique on lab_orders(patient_mrn, test_type)
    where patient_mrn is not null and status <> all (array['Reported','Resulted','Completed']);
  create table lab_results(id uuid primary key default gen_random_uuid(), mrn text, test_name text, panel_name text,
    result_value text, unit text, reference_range text, flag text, time_drawn text, loinc_code text,
    loinc_display text, created_by_type provenance_origin not null default 'human',
    created_at timestamptz not null default now());
  create function attending_of_record(a text, b text, c text) returns text language sql as $$ select 'Dr. A' $$;
`;

type Row = Record<string, unknown>;
type Lab = {
  loinc: string;
  name: string;
  unit: string;
  ref: string;
  lo: number;
  hi: number;
  criticalLow?: number;
  criticalHigh?: number;
  abnormalChance: number;
  abnormal: [number, number];
};
let db: PGlite;
const q = async (sql: string, params?: unknown[]) => (await db.query<Row>(sql, params)).rows;
const one = async (sql: string, params?: unknown[]) => (await q(sql, params))[0];
const run = async () => (await one("select generate_admission_workup() r")).r;
const admit = (mrn: string, complaint: string, minutesAgo = 10, extra = "null") =>
  db.exec(`insert into patients(mrn,name,facility_name,chief_complaint,status,assigned_department,created_at)
    values ('${mrn}','Pat ${mrn}','Memorial Hospital','${complaint}','Admitted',${extra},
      now() - interval '${minutesAgo} minutes')`);
const age = () => db.exec("update lab_orders set created_at = created_at - interval '2 minutes'");

const flagOf = (l: Lab, v: number) =>
  (l.criticalHigh != null && v >= l.criticalHigh) || (l.criticalLow != null && v <= l.criticalLow)
    ? "C"
    : v < l.lo
      ? "L"
      : v > l.hi
        ? "H"
        : "N";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run more than once
}, 60_000);
afterAll(() => db.close());
beforeEach(() =>
  db.exec(`truncate patients, lab_orders, lab_results, system_settings;
    insert into system_settings values (1, true)`),
);

describe("parity with the browser's TypeScript", () => {
  const complaints = [
    ...PATIENT_COMPLAINTS.map((c) => c.text),
    ...CLINICAL_SCENARIOS.flatMap((s) => s.complaints),
  ].flatMap((c) => [c, `Post-discharge follow-up for ${c}`]);
  const words = [
    "",
    "rash on arm",
    "car crash",
    "passed out",
    "Suicidal thoughts",
    "x-ray",
    "biopsy",
    "pre-op",
    "septic",
    "allergic",
    "pregnant",
    "toddler",
  ];

  it("routes every complaint to the same department", async () => {
    const all = [...complaints, ...words];
    const rows = await q("select c, route_department(c) d from unnest($1::text[]) c", [all]);
    expect(rows).toHaveLength(all.length);
    for (const r of rows) expect(r.d, String(r.c)).toBe(routeDepartment(String(r.c)));
  });

  it("holds the same first five labs, with the same ranges and flags, for every presentation", async () => {
    const rows = (await q("select * from sim_lab_profiles")) as unknown as Array<{
      key: string;
      complaints: string[];
      condition: string;
      labs: Lab[];
    }>;
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const check = (
      row: (typeof rows)[number] | undefined,
      tpl: ReturnType<typeof templateForPresentation>,
    ) => {
      expect(row?.condition).toBe(tpl.condition);
      const pick = (l: { loinc: string; name: string; unit: string; ref: string }) => [
        l.loinc,
        l.name,
        l.unit,
        l.ref,
      ];
      const labs = tpl.labs.slice(0, 5);
      expect(row!.labs.map(pick)).toEqual(labs.map(pick));
      labs.forEach((l, i) => {
        const mine = row!.labs[i];
        const min = Math.min(mine.abnormal[0], mine.abnormalChance < 1 ? mine.lo : Infinity);
        const max = Math.max(mine.abnormal[1], mine.abnormalChance < 1 ? mine.hi : -Infinity);
        for (let n = 0; n < 300; n++) {
          const s = l.gen();
          expect(s.flag, `${row!.key} ${l.name} ${s.value}`).toBe(flagOf(mine, s.value));
          expect(s.value).toBeGreaterThanOrEqual(min);
          expect(s.value).toBeLessThanOrEqual(max);
        }
      });
    };
    for (const s of CLINICAL_SCENARIOS)
      for (const c of s.complaints) {
        const key = c.trim().toLowerCase().replace(/\s+/g, " ");
        const hits = rows.filter((r) => r.complaints.includes(key));
        expect(hits, c).toHaveLength(1);
        check(hits[0], templateForPresentation(c, null));
      }
    for (const d of DEPARTMENTS)
      check(
        byKey.get(`department:${d}`) ?? byKey.get("department:Family Medicine"),
        templateForPresentation("no such complaint", d),
      );
    expect(rows.flatMap((r) => r.labs).every((l) => l.name && l.loinc)).toBe(true);
  });
});

describe("generate_admission_workup", () => {
  it("assigns the department, orders the labs once, then results them once", async () => {
    await admit("M1", "Crushing chest pain with sweating and nausea");
    await admit("M2", "Post-discharge follow-up for Severe abdominal pain, started this morning");
    const expected = {
      m1: templateForPresentation("Crushing chest pain with sweating and nausea", "Cardiology"),
      m2: templateForPresentation("follow-up", "Gastroenterology"),
    };
    const n = Math.min(5, expected.m1.labs.length) + Math.min(5, expected.m2.labs.length);
    expect(await run()).toEqual({ departments: 2, lab_orders: n, lab_results: 0 });
    expect(await q("select mrn, assigned_department d from patients order by 1")).toEqual([
      { mrn: "M1", d: "Cardiology" },
      { mrn: "M2", d: "Gastroenterology" },
    ]);
    expect(
      (await q("select test_type t from lab_orders where patient_mrn = 'M2'"))
        .map((r) => r.t)
        .sort(),
    ).toEqual(
      expected.m2.labs
        .slice(0, 5)
        .map((l) => l.name)
        .sort(),
    );

    expect(await run()).toEqual({ departments: 0, lab_orders: 0, lab_results: 0 });
    await age();
    expect(await run()).toEqual({ departments: 0, lab_orders: 0, lab_results: n });
    expect(await run()).toEqual({ departments: 0, lab_orders: 0, lab_results: 0 });

    const orders = await q("select * from lab_orders");
    for (const o of orders) {
      expect(o).toMatchObject({
        status: "Reported",
        ordered_by: "Auto Doc",
        created_by_type: "automation",
      });
      expect(o.resulted_at).not.toBeNull();
      const d = (o.results_data as Array<Record<string, unknown>>)[0];
      expect(o.result_value).toContain(`${o.test_type}: ${d.value}`);
      const [res] = await q("select * from lab_results where mrn = $1 and test_name = $2", [
        o.patient_mrn,
        o.test_type,
      ]);
      expect(res).toMatchObject({ flag: d.flag, loinc_code: o.loinc_code });
      expect(Number(res.result_value)).toBe(d.value);
    }
    expect((await one("select count(*)::int n from lab_results")).n).toBe(n);
  });

  it("leaves patients the browser is handling, or has handled, alone", async () => {
    await admit("NEW", "Asthma attack not relieved by my inhaler", 2);
    await admit("SEEN", "Asthma attack not relieved by my inhaler", 30, "'Oncology'");
    await db.exec(`insert into lab_orders(patient_mrn,patient_name,facility_name,requested_by,test_type,status,source)
      values ('SEEN','x','Memorial Hospital','Dr','WBC','Reported','auto-doc-cascade')`);
    await db.exec(`insert into patients(mrn,facility_name,chief_complaint,status,created_at)
      values ('GONE','Memorial Hospital','cough','Discharged', now() - interval '1 hour')`);
    expect(await run()).toEqual({ departments: 1, lab_orders: 0, lab_results: 0 });
    await age();
    expect(await run()).toMatchObject({ lab_results: 0 });
    expect((await one("select assigned_department d from patients where mrn = 'SEEN'")).d).toBe(
      "Oncology",
    );
  });

  it("an order still open blocks the browser's copy of the same test", async () => {
    await admit("M1", "Asthma attack not relieved by my inhaler");
    await run();
    await expect(
      db.exec(`insert into lab_orders(patient_mrn,patient_name,facility_name,requested_by,test_type,status,source)
        select patient_mrn,'x','f','d',test_type,'Ordered','auto-doc-cascade' from lab_orders limit 1`),
    ).rejects.toThrow(/lab_orders_inflight_unique/);
  });

  it("replaces the order sweep's placeholder with a real result", async () => {
    await admit("M1", "Asthma attack not relieved by my inhaler");
    await run();
    await age();
    await db.exec(
      "update lab_orders set status='Reported', resulted_at=now(), result_value='finalized by workflow sweep'",
    );
    await run();
    expect(
      (
        await one(
          "select count(*)::int n from lab_orders where result_value like '%workflow sweep%'",
        )
      ).n,
    ).toBe(0);
  });

  it("does nothing when automation is off", async () => {
    await admit("M1", "cough");
    await db.exec("update system_settings set automation_enabled = false");
    expect(await run()).toEqual({ skipped: true });
    expect((await one("select count(*)::int n from lab_orders")).n).toBe(0);
  });

  it("is scheduled once and is closed to the API roles", async () => {
    expect(await q("select jobname, schedule from cron.job")).toEqual([
      { jobname: "generate-admission-workup-1min", schedule: "* * * * *" },
    ]);
    expect(
      await one(`select has_function_privilege('anon','generate_admission_workup()','execute') f,
        has_table_privilege('authenticated','sim_lab_profiles','select') t`),
    ).toEqual({ f: false, t: false });
  });
});
