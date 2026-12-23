// @vitest-environment node
/** Runs the real clinical worklists migration in PGlite, twice, and uses it as the browser's role does. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261223100000_clinical_worklists.sql"),
  "utf8",
);
const SCHEMA = `
  create role anon; create role authenticated; create role service_role; create role powerbi_reader;
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  create type provenance_origin as enum ('human','automation','system','unknown');
  create publication supabase_realtime;
  create table data_retention_policies(table_name text primary key, mode text, ts_column text, mrn_column text,
    purge_order int, guard_active_patient boolean, enabled boolean, extra_predicate text);
  create table patients(mrn text unique, name text, first_name text, last_name text, room text, status text,
    facility_name text, assigned_department text);
  create table lab_results(id uuid primary key default gen_random_uuid(), mrn text, test_name text, panel_name text,
    result_value text, unit text, reference_range text, flag text, created_at timestamptz default now());
  create table radiology_orders(id uuid primary key default gen_random_uuid(), patient_mrn text, facility_name text,
    exam_type text, status text, impression text, pending_critical boolean, resulted_at timestamptz,
    updated_at timestamptz default now());
  create table medication_orders(id uuid primary key default gen_random_uuid(), mrn text, patient_mrn text,
    drug text, drug_name text, medication text, medication_name text, name text, status text, rxnorm_code text,
    ingredient_rxcui text);
  create table clinical_safety_alerts(id uuid primary key default gen_random_uuid(), medication_order_id uuid,
    rule_id text, status text);
  create table mar_logs(id uuid primary key default gen_random_uuid(), mrn text, patient_mrn text,
    medication_name text, given_by text, given_at timestamptz, administered_by text, administered_at timestamptz,
    created_at timestamptz default now());
  create table allergies(mrn text, substance text);
  -- the live function matches value sets; here a drug conflicts with an allergy of the same name
  create function medication_allergy_conflict(p_mrn text, p_rxcuis text[], p_name text)
    returns table(allergy text, drug_set text, allergen_set text, set_size int) language sql stable as $$
    select substance, 'x', null::text, 1 from allergies where mrn = p_mrn and lower(substance) = lower(p_name) $$;
  insert into patients values
    ('M1','Ann Lee','Ann','Lee','101-A','Admitted','Alpha','Cardiology'),
    ('M2',null,'Bo','Ray',null,'Discharged','Alpha',null),
    ('M3',null,'Cy','Fox','102-A','Admitted','Beta',null);
`;

type Row = Record<string, unknown>;
let db: PGlite;
const q = async (sql: string, params?: unknown[]) => (await db.query<Row>(sql, params)).rows;
const lab = async (mrn: string, flag = "CRITICAL") =>
  (
    await q(
      `insert into lab_results(mrn,test_name,result_value,unit,reference_range,flag)
       values ($1,'Troponin I','2.93','ng/mL','<0.04',$2) returning id`,
      [mrn, flag],
    )
  )[0].id as string;
const open = (facility: string | null = "Alpha", mrn: string | null = null) =>
  q("select * from open_critical_results($1,$2)", [facility, mrn]);
const ack = async (id: string, by = "Sarah", kind = "lab") =>
  (
    await q(
      `insert into critical_result_acks(result_kind,result_id,mrn,facility_name,result_summary,acknowledged_by,
         read_back_text,action_taken,acknowledged_at)
       values ($2,$1,'WRONG','WRONG','WRONG',$3,'2.93','called',now() - interval '1 day') returning *`,
      [id, kind, by],
    )
  )[0];
const retract = (ackId: unknown, by = "Sarah") =>
  q(
    `insert into critical_result_acks(action,retracts_id,result_kind,result_id,mrn,result_summary,acknowledged_by)
     values ('retract',$1,'lab',gen_random_uuid(),'x','x',$2)`,
    [ackId, by],
  );

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION);
}, 60_000);
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec(`reset role; truncate lab_results, radiology_orders, critical_result_acks, clinical_task_events,
    medication_orders, clinical_safety_alerts, mar_logs, allergies; set role anon;`);
});

describe("critical results", () => {
  it("lists critical labs and critical imaging for the facility, and nothing else", async () => {
    await lab("M1");
    await lab("M1", "HIGH");
    await lab("M2");
    await lab("M3");
    await q(`insert into radiology_orders(patient_mrn,exam_type,status,impression,pending_critical) values
      ('M1','CT Head','Reported','Hemorrhage. Critical result.',false),
      ('M1','US Leg','Reported','Occlusive deep vein thrombosis.',true),
      ('M1','CXR','Reported','No critical findings.',false),
      ('M1','MRI','In Progress',null,true)`);
    const rows = await open();
    expect(rows.map((r) => r.test_name).sort()).toEqual([
      "CT Head",
      "Troponin I",
      "Troponin I",
      "US Leg",
    ]);
    expect(rows.find((r) => r.mrn === "M2")).toMatchObject({
      patient_name: "Bo Ray",
      patient_status: "Discharged",
    });
    expect(await open(null, "M3")).toHaveLength(1);
  });

  it("takes patient, result and time from the database, not from the caller", async () => {
    const row = await ack(await lab("M1"));
    expect(row).toMatchObject({
      mrn: "M1",
      facility_name: "Alpha",
      result_summary: "Troponin I: 2.93 ng/mL",
    });
    expect(Date.now() - (row.acknowledged_at as Date).getTime()).toBeLessThan(60_000);
    expect(await open()).toEqual([]);
  });

  it("refuses an acknowledgement without a read-back or action, or for a result that is not critical", async () => {
    const id = await lab("M1");
    await expect(
      q(
        `insert into critical_result_acks(result_kind,result_id,mrn,result_summary,acknowledged_by,read_back_text)
         values ('lab',$1,'M1','x','Sarah','2.93')`,
        [id],
      ),
    ).rejects.toThrow(/complete/);
    await expect(ack(await lab("M1", "HIGH"))).rejects.toThrow(/no longer exists/);
    expect(await open()).toHaveLength(1);
  });

  it("undo puts the result back, once, for the same person, within a minute", async () => {
    const a = await ack(await lab("M1"));
    await expect(retract(a.id, "Someone else")).rejects.toThrow(/Only Sarah/);
    await retract(a.id);
    expect(await open()).toHaveLength(1);
    await expect(retract(a.id)).rejects.toThrow(/unique/);

    const late = await ack(await lab("M1"));
    await db.exec(
      `reset role; update critical_result_acks set acknowledged_at = now() - interval '2 minutes'
        where id = '${late.id}'; set role anon;`,
    );
    await expect(retract(late.id)).rejects.toThrow(/has passed/);
  });

  it("lets the browser add and read, never change or remove", async () => {
    await ack(await lab("M1"));
    for (const t of ["critical_result_acks", "clinical_task_events"]) {
      await expect(q(`delete from ${t}`)).rejects.toThrow(/permission denied/);
      await expect(q(`update ${t} set mrn = 'x'`)).rejects.toThrow(/permission denied/);
      await expect(q(`truncate ${t}`)).rejects.toThrow(/permission denied/);
    }
  });
});

describe("task events", () => {
  it("stamps the server time", async () => {
    const [r] = await q(
      `insert into clinical_task_events(mrn,category,task_key,label,event,actor,created_at)
       values ('M1','nursing','fall','Fall','done','Sarah','2000-01-01') returning created_at`,
    );
    expect(Date.now() - (r.created_at as Date).getTime()).toBeLessThan(60_000);
  });
});

describe("repeat doses", () => {
  const order = async (status = "Administered") =>
    (
      await q(
        `insert into medication_orders(patient_mrn,medication_name,status) values ('M1','Ceftriaxone',$1) returning id`,
        [status],
      )
    )[0].id as string;
  const give = (id: string, due = "2026-12-22T20:00:00Z", by: string | null = "Sarah") =>
    q(
      `insert into mar_logs(medication_order_id,due_at,mrn,medication_name,given_by)
       values ($1,$2,'WRONG','WRONG',$3) returning *`,
      [id, due, by],
    );
  const alert = (id: string, status: string, rule = "rule1-drug-allergy") =>
    q("insert into clinical_safety_alerts(medication_order_id,rule_id,status) values ($1,$2,$3)", [
      id,
      rule,
      status,
    ]);

  it("records a dose once per due time, for the order's own patient and drug", async () => {
    const id = await order();
    expect((await give(id))[0]).toMatchObject({
      mrn: "M1",
      medication_name: "Ceftriaxone",
      administered_by: "Sarah",
    });
    await expect(give(id)).rejects.toThrow(/unique/);
    await give(id, "2026-12-23T04:00:00Z");
    await expect(give(id, "2026-12-23T12:00:00Z", " ")).rejects.toThrow(/name of the person/);
  });

  it("refuses held, rejected, home and unverified orders", async () => {
    for (const s of ["HELD_SAFETY_REVIEW", "REJECTED_SAFETY_ALERT", "Home Medication", "Approved"])
      await expect(give(await order(s)), s).rejects.toThrow(/cannot be given/);
  });

  it("refuses a dose when an alert is open or upheld, or an allergy was charted since", async () => {
    const pending = await order();
    await alert(pending, "Pending Review", "rule4");
    await expect(give(pending)).rejects.toThrow(/safety alert/);

    await q("insert into allergies values ('M1','ceftriaxone')");
    const id = await order();
    await expect(give(id)).rejects.toThrow(/allergy/);
    await alert(id, "Overridden");
    await give(id);
  });

  it("leaves dose records without an order alone", async () => {
    await q("insert into mar_logs(mrn,medication_name) values ('M9','Other')");
    expect((await q("select mrn from mar_logs"))[0].mrn).toBe("M9");
  });
});

it("registers the tables for live updates and retention", async () => {
  const live = await q("select tablename from pg_publication_tables order by 1");
  expect(live.map((r) => r.tablename)).toEqual(["clinical_task_events", "critical_result_acks"]);
  await db.exec("reset role");
  expect(await q("select 1 from data_retention_policies")).toHaveLength(2);
});
