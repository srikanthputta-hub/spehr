// @vitest-environment node
/** Runs the real phase 2 dashboard functions in PGlite against a small network with hand-countable events. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  NETWORK_METRICS_SCHEMA,
  NETWORK_METRICS_SEED,
} from "./test-support/network-metrics-harness";

/** The phase 2 functions, then the corrections that replace three of them and nd_now. */
const FUNCTIONS = [
  "20261222100000_network_dashboard_functions_p2.sql",
  "20261222150000_network_dashboard_qa_fixes.sql",
]
  .map((f) => readFileSync(resolve(__dirname, "../../supabase/migrations", f), "utf8"))
  .join("\n");

/** What phase 2 reads on top of the shared harness. */
const SCHEMA = `
  alter table patients add column snomed_codes text[];
  alter table fhir_invoices add column tax numeric;
  alter table fhir_payment_notices add column payment_origin text;
  alter table medication_orders add column status text, add column mrn text, add column patient_mrn text,
    add column rxnorm_display text, add column medication text, add column drug text,
    add column administered_at timestamptz;
  alter table lab_orders add column patient_mrn text, add column test_type text, add column resulted_at timestamptz;
  alter table lab_results add column test_name text;
  alter table radiology_orders add column patient_mrn text, add column modality text,
    add column ordered_at timestamptz, add column resulted_at timestamptz;
  alter table clinical_safety_alerts add column mrn text, add column kind text, add column family text;
  create table cds_suggestions(id uuid primary key default gen_random_uuid(), mrn text, suggestion_id text,
    dismissed bool, created_at timestamptz default now());
  create table conditions(id uuid primary key default gen_random_uuid(), mrn text, snomed_code text,
    clinical_status text);
  create table custom_value_sets(id uuid primary key default gen_random_uuid(), name text, status text,
    vocabulary text, type text, codes jsonb, published_at timestamptz);
  create table value_set_dependencies(id uuid primary key default gen_random_uuid(), value_set_id uuid,
    value_set_name text, consumer text);
  create table value_set_uses(id uuid primary key default gen_random_uuid(), consumer text, value_set_name text,
    use_type text, config jsonb default '{}', enabled bool default true);
  create table value_set_reads(value_set_id uuid, consumer text, read_count bigint, first_read_at timestamptz,
    last_read_at timestamptz);
  create table vsac_authoring_packets(id uuid primary key default gen_random_uuid(), title text, status text,
    updated_at timestamptz default now());
  create table terminology_requests(id uuid primary key default gen_random_uuid(), status text,
    requested_at timestamptz default now());
  create table value_set_audit_findings(id uuid primary key default gen_random_uuid(), kind text, status text);
`;
const SEED = `
  delete from clinical_safety_alerts; delete from medication_orders; delete from lab_results;
  update patients set snomed_codes = '{38341003}' where mrn = 'A1';
  insert into conditions(mrn, snomed_code, clinical_status) values
    ('A1','38341003','active'), ('B1','59621000','active'), ('A2','38341003','resolved');
  insert into clinical_safety_alerts(facility_name, status, rule_id, mrn, created_at, family) values
    ('Alpha','Pending Review','rule4-sepsis','A1', now() - interval '30 min',
      'Sepsis · Value Sets: Sepsis Indicators [rule4:1] (x)'),
    ('Alpha','Rejected','rule2-anticoag-bleed','A1', now() - interval '7 hours',
      'Bleed · Value Sets: Blood Thinners, NSAIDs [rule2:1] (x)'),
    ('Beta','Rejected','rule4-sepsis','GONE', now() - interval '2 hours', null),
    ('Beta','Rejected','rule4-sepsis','B1', now() - interval '40 hours', null);
  insert into cds_suggestions(mrn, suggestion_id, dismissed, created_at) values
    ('A1','care-gap:af', false, now() - interval '30 min'), ('A2','care-gap:af', true, now() - interval '30 min'),
    ('A3','acs', false, now() - interval '3 hours');
  insert into lab_results(mrn, flag, test_name, created_at) values
    ('A1','CRITICAL','Potassium', now() - interval '30 min'), ('A1','NORMAL','Sodium', now() - interval '30 min'),
    ('B1','LOW','Sodium', now() - interval '13 hours');
  insert into lab_orders(facility_name, patient_mrn, test_type, created_at, resulted_at) values
    ('Alpha','A1','Potassium', now() - interval '30 min', now() - interval '30 min' + interval '8 seconds');
  insert into medication_orders(facility_name, patient_mrn, status, rxnorm_display, created_at, administered_at) values
    ('Alpha','A1','Administered','Atorvastatin 80 mg', now() - interval '30 min', now() - interval '28 min'),
    ('Alpha','A2','Administered','atorvastatin calcium', now() - interval '8 hours', now() - interval '8 hours' + interval '2 min'),
    ('Beta','B1','REJECTED_SAFETY_ALERT','Ibuprofen', now() - interval '1 hour', null);
  insert into radiology_orders(facility_name, patient_mrn, modality, created_at, ordered_at, resulted_at) values
    ('Beta','B1','CT', now() - interval '20 hours', now() - interval '20 hours', now() - interval '20 hours' + interval '3 min');
  update fhir_invoices set tax = 10;
  update fhir_charge_items set amount = amount - 10;
  update fhir_payment_notices set payment_origin = 'auto-pay-timeout';

  insert into custom_value_sets(name, status, vocabulary, type, codes, published_at) values
    ('Hypertension','published','SNOMED CT','intensional','[{"code":"38341003"},{"code":"59621000"}]','2026-12-07'),
    ('Sepsis Indicators','published','SNOMED CT','extensional','[{"code":"91302008"}]','2026-12-07'),
    ('Anticoagulants','published','RxNorm','extensional','[{"code":"1"}]','2026-12-07'),
    ('NSAIDs','published','RxNorm','extensional','[{"code":"2"}]','2026-12-07'),
    ('Old Set','deprecated','SNOMED CT','extensional', null,'2026-12-01');
  insert into value_set_dependencies(value_set_id, value_set_name, consumer)
    select id, case name when 'Anticoagulants' then 'Blood Thinners' else name end, 'Safety Alerts Engine'
      from custom_value_sets where status = 'published';
  insert into value_set_reads select id, 'Safety Alerts Engine', 12, '2026-12-11', now() from custom_value_sets
    where name = 'Sepsis Indicators';
  insert into value_set_uses(consumer, value_set_name, use_type, config, enabled) values
    ('Safety Alerts Engine','Sepsis Indicators','condition_alert','{"rule_key":"rule4-sepsis"}', true),
    ('Flags','blood thinners','chart_chip','{}', true),
    ('Flags','Hypertension','chart_chip','{}', false),
    ('Care Gaps','Hypertension','care_gap','{"gap_key":"af","condition_set":"Hypertension",
      "expected_set":"Anticoagulants","gaps":[{"gap_key":"statin","condition_set":"Hypertension",
      "expected_set":"SPEHR Statins"}]}', true),
    ('CDS Order Sets','SPEHR Shock','order_set_trigger','{"order_set_id":"acs"}', true);
  insert into vsac_authoring_packets(title, status) values ('Statins','authoring_in_vsac'), ('Shock','withdrawn');
  insert into terminology_requests(status) values ('awaiting_steward'), ('awaiting_steward'), ('resolved');
  insert into value_set_audit_findings(kind, status) values ('code_wiring','done'), ('inert_binding','open');
`;

let db: PGlite;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (expr: string): Promise<any> =>
  (await db.query<{ r: unknown }>(`select ${expr} r`)).rows[0].r;
const sum = (rows: Record<string, number>[], k: string) =>
  rows.reduce((n, r) => n + Number(r[k] ?? 0), 0);

describe("network dashboard functions, phase 2", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec("set time zone 'UTC'");
    await db.exec(NETWORK_METRICS_SCHEMA);
    await db.exec(NETWORK_METRICS_SEED);
    await db.exec(SCHEMA);
    await db.exec(SEED);
    await db.exec(FUNCTIONS);
    await db.exec(FUNCTIONS);
    await db.exec("set role anon"); // everything below runs as the app does
  }, 60_000);
  afterAll(() => db.close());

  it("nd_quality_cube: events carry the patient's department and payer, old ones stay out", async () => {
    const q = await call("nd_quality_cube(9999)"); // capped at 28 hours
    const of = (t: string) => q.rows.filter((r: { t: string }) => r.t === t);
    expect(sum(of("alert"), "n")).toBe(3);
    expect(sum(of("alert"), "open")).toBe(1);
    expect(of("alert")).toContainEqual({
      h: 0,
      fac: "Alpha",
      dept: "Cardiology",
      payer: "Aetna",
      t: "alert",
      k: "rule4-sepsis",
      n: 1,
      open: 1,
    });
    // a purged patient still counts, without a department
    expect(of("alert")).toContainEqual(
      expect.objectContaining({ fac: "Beta", dept: "Not recorded", h: 2 }),
    );
    // of three suggestions one was dismissed and one belongs to a discharged patient
    expect([sum(of("cds"), "n"), sum(of("cds"), "open")]).toEqual([3, 1]);
    expect([sum(of("critical"), "n"), sum(of("stopped"), "n")]).toEqual([1, 1]);
    expect(sum((await call("nd_quality_cube(6)")).rows, "n")).toBe(7);
  });

  it("nd_quality_cube: cohorts count admitted patients once, on active codes only", async () => {
    const { cohorts, since } = await call("nd_quality_cube()");
    expect(cohorts.map((c: { k: string }) => c.k)).toEqual(["Hypertension", "Hypertension"]);
    expect(sum(cohorts, "n")).toBe(2);
    expect(since.alert).toBeTruthy();
  });

  it("nd_orders_cube: counts, flags, drug names merged, medians", async () => {
    const o = await call("nd_orders_cube()");
    expect(
      ["med", "lab", "rad", "normal", "low", "critical", "high"].map((k) => sum(o.rows, k)),
    ).toEqual([3, 1, 1, 1, 1, 1, 0]);
    expect(o.items).toContainEqual({
      t: "med",
      k: "Atorvastatin",
      fac: "Alpha",
      n6: 1,
      n12: 2,
      n24: 2,
    });
    expect(o.median_secs).toEqual({ med: 120, lab: 8, rad: 180 });
  });

  it("nd_revenue_cube: charges plus tax equal what the discharges were billed", async () => {
    const r = await call("nd_revenue_cube()");
    // the flow cube test counts 750.5 billed for the same seed
    expect(sum(r.charges, "a24")).toBe(750.5);
    expect(sum(r.charges, "a6")).toBe(350.5);
    expect(
      sum(
        r.charges.filter((c: { k: string }) => c.k === "tax"),
        "a24",
      ),
    ).toBe(30);
    expect(r.paid).toEqual([
      expect.objectContaining({ fac: "Beta", n24: 1, a24: 400, auto24: 1, n6: 0, auto6: 0, a6: 0 }),
    ]);
    expect(r.median_hours_to_pay).toBe(3);
  });

  it("nd_terminology: a set answers to the name its consumer uses", async () => {
    const t = await call("nd_terminology()");
    const set = (n: string) => t.sets.find((s: { name: string }) => s.name === n);
    expect(set("Anticoagulants")).toMatchObject({
      bound: 1,
      uses: 2, // its own chip, and the care gap that expects it
      kinds: ["care_gap", "chart_chip"],
      reads: 0,
      alerts: 1,
    });
    expect(set("Sepsis Indicators")).toMatchObject({
      reads: 12,
      readers: ["Safety Alerts Engine"],
      alerts: 1,
      codes: 1,
    });
    expect(set("Hypertension")).toMatchObject({ uses: 1, kinds: ["care_gap"] }); // the disabled chip is left out
    expect(set("Old Set")).toMatchObject({ status: "deprecated", codes: 0, bound: 0 });
  });

  it("nd_terminology: rules are ready only when every set they need is published", async () => {
    const t = await call("nd_terminology()");
    const rule = (k: string) => t.rules.find((r: { k: string }) => r.k === k);
    expect(rule("rule4-sepsis")).toEqual({ t: "alert", k: "rule4-sepsis", n: 2, ready: true });
    expect(rule("rule2-anticoag-bleed")).toMatchObject({ n: 1, ready: true }); // built in, no use row
    expect(rule("af")).toEqual({ t: "care_gap", k: "af", n: 2, ready: true });
    expect(rule("statin")).toEqual({ t: "care_gap", k: "statin", n: 0, ready: false });
    expect(rule("acs")).toMatchObject({ t: "order_set", n: 1, ready: false });
    expect(t.waiting).toEqual([
      { name: "SPEHR Shock", uses: 1, kinds: ["order_set_trigger"], stage: null },
      { name: "SPEHR Statins", uses: 1, kinds: ["care_gap"], stage: "authoring_in_vsac" },
    ]);
    expect(sum(t.uses, "n")).toBe(4);
    expect(sum(t.uses, "waiting")).toBe(2);
    expect(t.requests).toContainEqual({ status: "awaiting_steward", n: 2 });
    expect(t.findings).toContainEqual({ kind: "inert_binding", status: "open", n: 1 });
  });

  it("nd_now and nd_terminology say when the alerts begin", async () => {
    const since = (await call("nd_now()")).since.alert;
    expect(since).toBeTruthy();
    expect((await call("nd_terminology()")).since).toEqual({
      alert: since,
      cds: expect.any(String),
    });
  });

  it("nd_orders_cube: one name per drug, complete lists, no result without a bucket", async () => {
    await db.exec(`reset role;
      delete from medication_orders; delete from lab_results;
      insert into medication_orders(facility_name, patient_mrn, rxnorm_display, created_at)
        select 'Beta', 'B1', d, now() - interval '20 hours' from unnest(array[
          'Albuterol', 'albuterol sulfate', 'Piperacillin', 'piperacillin sodium', 'Piperacillin anhydrous',
          'Potassium Chloride', 'sodium chloride 0.9%', 'ipratropium bromide monohydrate', 'heparin, porcine',
          'Heparin 60 units/kg', 'amoxicillin-clavulanate', 'amoxicillin / clavulanate',
          'amoxicillin 875 mg / clavulanate 125 mg oral tablet', 'amoxicillin sodium']) d;
      -- 40 drugs ordered twice at Alpha, and one ordered once there but in the last 6 hours
      insert into medication_orders(facility_name, patient_mrn, rxnorm_display, created_at)
        select 'Alpha', 'A1', 'drug' || chr(65 + i / 26) || chr(65 + i % 26), now() - interval '20 hours'
          from generate_series(0, 39) i, generate_series(1, 2);
      insert into medication_orders(facility_name, patient_mrn, rxnorm_display, created_at)
        values ('Alpha', 'A1', 'zoledronate', now() - interval '1 hour');
      insert into lab_results(mrn, flag, created_at) values
        ('A1', null, now()), ('A1', 'ABNORMAL', now()), ('A1', 'High', now());
      set role anon`);
    const o = await call("nd_orders_cube()");
    type Item = { t: string; k: string; fac: string; n6: number; n24: number };
    const at = (fac: string): Item[] => o.items.filter((i: Item) => i.t === "med" && i.fac === fac);
    expect(Object.fromEntries(at("Beta").map((i) => [i.k, i.n24]))).toEqual({
      Albuterol: 2,
      Piperacillin: 3,
      "Potassium Chloride": 1,
      "Sodium Chloride": 1,
      Ipratropium: 1,
      Heparin: 2,
      "Amoxicillin / Clavulanate": 3,
      Amoxicillin: 1,
    });
    expect(at("Alpha")).toContainEqual(expect.objectContaining({ k: "Zoledronate", n6: 1 }));
    expect(at("Alpha").length).toBeLessThan(41);
    expect(at("Alpha").find((i) => i.k === "Other")!.n24).toBeGreaterThan(0);
    for (const fac of ["Alpha", "Beta"])
      expect(at(fac).reduce((n, i) => n + i.n24, 0)).toBe(
        sum(
          o.rows.filter((r: { fac: string }) => r.fac === fac),
          "med",
        ),
      );
    expect(["unflagged", "high", "normal"].map((k) => sum(o.rows, k))).toEqual([2, 1, 0]);
  });
});
