// @vitest-environment node
/** Runs the real data-realism migration in PGlite and checks its SQL copies of the TypeScript rules. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import facilityData from "@/data/facility-specialties.json";
import { presentingComplaint } from "./clinical-scenarios";
import { BILLABLE_FOR_HEADER, toBillableIcd10 } from "./icd10-billable";
import { ageFromDob, sexForFirstName } from "./synthetic-person";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261222170000_data_realism.sql"),
  "utf8",
);

const PATIENT_TEXT =
  `first_name last_name name gender biological_sex gender_identity status facility_name
  chief_complaint room occupation address phone emergency_contact_name emergency_contact_relationship
  emergency_contact_phone insurance_provider insurance_policy_number guarantor primary_care_physician hpi_onset
  hpi_location hpi_duration hpi_character hpi_aggravating_factors hpi_alleviating_factors hpi_severity
  past_medical_history past_surgical_history past_hospitalizations family_history environmental_allergies allergies
  current_medications assigned_department admission_source discharge_summary`
    .split(/\s+/)
    .map((c) => `${c} text`)
    .join(", ");

const SCHEMA = `
  create role anon; create role authenticated;
  create type provenance_origin as enum ('human','automation','system','unknown');
  create table system_settings(id int primary key, automation_enabled boolean, ghost_safety_demo_counter int default 0);
  insert into system_settings values (1, true, 0);
  create table patients(id uuid primary key default gen_random_uuid(), mrn text unique, dob date, age int,
    ${PATIENT_TEXT}, icd10_codes text[], admission_time timestamptz, discharge_time timestamptz,
    target_discharge_at timestamptz, created_at timestamptz not null default now());
  create table facility_profiles(facility_name text, specialty_key text, own_share numeric, enabled boolean);
  insert into facility_profiles values ('Memorial Hospital','ed_general',1,true);
  create table ghost_case_templates(id int primary key, specialty_key text, complaint text, min_age int, max_age int,
    sex text, chronic text[], hpi_location text, enabled boolean default true);
  create table ghost_conditions(key text primary key, sort_order int, display_text text, snomed_code text,
    snomed_display text, icd10_code text, icd10_display text, med_classes text[], med_name text, med_dose text,
    med_route text, med_freq text, med_rxcui text);
  insert into ghost_conditions(key, sort_order, display_text, icd10_code) values
    ('htn',1,'Hypertension','I10'),('cad',2,'Coronary Artery Disease','I25.10'),('hld',3,'Hyperlipidemia','E78.5'),
    ('copd',4,'COPD','J44.9'),('t2dm',5,'Type 2 Diabetes','E11.9');
  create table bed_management(id serial primary key, facility_name text, room_number text, bed_letter text, status text,
    current_patient_mrn text, status_updated_at timestamptz);
  insert into bed_management(facility_name, room_number, bed_letter, status)
    select 'Memorial Hospital', n::text, 'A', 'Available' from generate_series(1, 200) n;
  create table custom_value_sets(name text, codes jsonb, status text);
  create table allergies(mrn text, substance text, substance_snomed text, reaction text, status text,
    coding_source text, created_by_type provenance_origin, unique (mrn, substance));
  create table conditions(id uuid primary key default gen_random_uuid(), mrn text, patient_name text, display_text text,
    category text, clinical_status text, verification_status text, onset_date timestamptz, snomed_code text,
    snomed_display text, icd10_code text, icd10_display text, coding_source text, coded_at timestamptz,
    created_by_type text);
  create table medication_orders(mrn text, patient_mrn text, patient_name text, drug_name text, medication_name text,
    dose text, route text, frequency text, rxnorm_code text, rxnorm_display text, coding_source text, status text,
    ordering_physician text, ordered_by text, facility_name text, created_by_type provenance_origin);
  create table fhir_appointments(id uuid primary key default gen_random_uuid(), patient_mrn text, patient_name text,
    status text, facility_name text, description text, service_type text, practitioner_name text, origin text,
    start_time timestamptz, admitted_at timestamptz);
  create table medical_terminology(id uuid primary key default gen_random_uuid(), code_system text, code text,
    display text, category text, description text, status text default 'Active', created_at timestamptz default now(),
    updated_at timestamptz default now(), created_by_type provenance_origin default 'unknown', author_id text,
    unique (code_system, code));
  create table medical_terminology_quarantine(like medical_terminology including defaults,
    quarantined_at timestamptz default now(), reason text not null);
  create unique index on medical_terminology_quarantine(id);
  create table data_fix_log(id uuid default gen_random_uuid(), table_name text, row_key text, column_name text,
    old_value text, new_value text, reason text, fixed_at timestamptz default now());
  create table lab_orders(id uuid primary key default gen_random_uuid(), patient_mrn text, patient_name text,
    facility_name text, requested_by text, test_type text, clinical_condition text, status text, ordered_by text,
    loinc_code text, loinc_display text, coding_source text, coded_at timestamptz, source text,
    created_by_type provenance_origin, collected_at timestamptz, resulted_at timestamptz, result_value text,
    results_data jsonb, created_at timestamptz default now());
  create table lab_results(mrn text, test_name text, panel_name text, result_value text, unit text,
    reference_range text, flag text, time_drawn text, loinc_code text, loinc_display text,
    created_by_type provenance_origin);
  create table sim_lab_profiles(key text primary key, complaints text[], condition text, labs jsonb);
  insert into sim_lab_profiles values ('scenario:acs', array['severe chest pain for the last two hours'], 'ACS',
    '[{"name":"Hemoglobin","loinc":"718-7","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,
       "abnormalChance":0.5,"abnormal":[8,18]}]');
  create function route_department(t text) returns text language sql as $$ select 'Cardiology' $$;
  create function attending_of_record(a text, b text, c text) returns text language sql as $$ select 'Dr. A' $$;
  create function facility_pcp(f text) returns text language sql as $$ select 'Dr. P' $$;
  create function facility_attending(f text) returns text language sql as $$ select 'Dr. A' $$;
  create sequence mrn_seq start 100000;
  create function gen_ghost_mrn() returns text language sql as $$ select 'MRN-' || nextval('mrn_seq') $$;
  create function _ghost_pick_template(s text, n numeric) returns ghost_case_templates language sql as $$
    select * from ghost_case_templates order by random() limit 1 $$;
  create function _ghost_insert_med_from_class(text,text,text,text,text[],text,text,text,text,text) returns void
    language sql as $$ select $$;
`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows of ad hoc queries
type Row = Record<string, any>;
let db: PGlite;
const q = async (sql: string, params?: unknown[]) => (await db.query<Row>(sql, params)).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  for (const [i, t] of facilityData.templates.entries())
    await db.query(
      "insert into ghost_case_templates(id, specialty_key, complaint, min_age, max_age, chronic) values ($1,$2,$3,18,89,$4)",
      [i, "ed_general", t.complaint, ["htn", "cad", "hld", "copd", "t2dm"]],
    );
  await db.exec(`
    insert into medical_terminology(code_system, code, display) values
      ('ICD-10','M54.5','Low back pain'),('ICD-10','E11.1','DKA'),('ICD-10','E11.10','DKA'),('ICD-10','I10','HTN'),
      ('ICD-10','S06.2X','TBI'),('ICD-10','LOCAL:x','Local'),('LOINC','718-7','Hemoglobin');
    insert into conditions(mrn, display_text, icd10_code) values ('OLD-1','fall','W19'),('OLD-1','HTN','I10'),
      ('OLD-1','TBI','S06.2X');
    insert into patients(mrn, status, facility_name, first_name, last_name, gender, age, dob, icd10_codes, created_at)
      select 'OLD-' || n, case when n <= 60 then 'Admitted' else 'Discharged' end, 'Memorial Hospital',
        'Legacy', 'Row ' || n, 'male', 17 + n, (((now() at time zone 'UTC') - interval '9 days')::date
        - make_interval(years => 17 + n))::date, array['R65.2','A41.9','R65.20','S06.2X'], now() - interval '9 days'
      from generate_series(1, 62) n;
    insert into patients(mrn, status, facility_name, age, dob, created_at)
      values ('MANUAL','Admitted','Memorial Hospital', 40, current_date - interval '40 years 100 days', now());`);
  await db.exec(MIGRATION);
}, 60_000);
afterAll(() => db.close());

describe("one-time corrections", () => {
  it("spreads birthdays without changing any age, and only on generated, admitted rows", async () => {
    const rows = await q("select mrn, age, dob::text, status from patients where mrn like 'OLD-%'");
    const days = new Set<string>();
    for (const r of rows) {
      expect(ageFromDob(r.dob), r.mrn).toBe(r.age);
      if (r.status === "Admitted") days.add(r.dob.slice(5));
    }
    expect(days.size).toBeGreaterThan(40);
    const [d] = await q(
      "select count(*)::int n from data_fix_log where column_name = 'dob' and row_key in ('OLD-61','OLD-62','MANUAL')",
    );
    expect(d.n).toBe(0);
  });

  it("replaces non-billable codes in the dictionary, conditions and admitted patients", async () => {
    expect(
      (await q("select code from medical_terminology where code_system='ICD-10' order by 1")).map(
        (r) => r.code,
      ),
    ).toEqual(["E11.10", "I10", "LOCAL:x", "M54.50"]);
    expect((await q("select code from medical_terminology_quarantine order by 1")).length).toBe(3);
    expect(
      (await q("select icd10_code c from conditions where mrn='OLD-1' order by display_text")).map(
        (r) => r.c,
      ),
    ).toEqual(["I10", null, "W19.XXXA"]);
    const [p] = await q("select icd10_codes c from patients where mrn='OLD-1'");
    expect(p.c).toEqual(["R65.20", "A41.9"]);
  });

  it("changes nothing on a second run", async () => {
    const snap = async () =>
      JSON.stringify([
        await q("select mrn, dob, icd10_codes from patients order by mrn"),
        await q("select code from medical_terminology order by 1"),
        await q("select count(*) from data_fix_log"),
      ]);
    const before = await snap();
    await db.exec(MIGRATION);
    expect(await snap()).toBe(before);
  });
});

describe("the SQL rules match the TypeScript", () => {
  it("icd10_billable", async () => {
    const codes = [
      ...Object.keys(BILLABLE_FOR_HEADER),
      ...Object.values(BILLABLE_FOR_HEADER),
      ..."I10 E11.65 S06.2X S06.2X0 S72.009A T80.5 T31.0 T86.11 T36.0X1A W01 Y92.230 Y04 M80.0 M84.459S Z03.89 R05.4".split(
        " ",
      ),
      " m54.5 ",
      "",
    ];
    const rows = await q("select c, icd10_billable(c) b from unnest($1::text[]) c", [codes]);
    for (const r of rows) expect(r.b, r.c).toBe(toBillableIcd10(r.c));
  });

  it("presenting_complaint", async () => {
    const texts = [
      "Post-discharge follow-up for Sudden onset right-sided weakness",
      "Post-discharge follow-up for Post-discharge follow-up for Chest pain",
      "Post-discharge follow-up for recent admission",
      "Post-discharge Neurology follow-up within 14 days: ischaemic stroke",
      "Severe chest pain",
      "",
    ];
    const rows = await q("select c, presenting_complaint(c) p from unnest($1::text[]) c", [texts]);
    for (const r of rows) expect(r.p, r.c).toBe(presentingComplaint(r.c));
    expect(rows[3].p).toBe("ischaemic stroke");
  });

  it("names and sexes", async () => {
    for (const sex of ["male", "female"]) {
      const [r] = await q("select ghost_first_names($1) n", [sex]);
      expect(r.n).toHaveLength(30);
      for (const n of r.n) expect(sexForFirstName(n)?.toLowerCase()).toBe(sex);
    }
  });
});

describe("generated patients", () => {
  it("are coherent: name, sex, age, date of birth, history; no repeated name in the facility", async () => {
    await db.exec(
      "delete from patients; update bed_management set status='Available', current_patient_mrn=null",
    );
    for (let i = 0; i < 25; i++) await db.exec("select auto_admit_ghost_patient()");
    const rows = await q("select *, dob::text d from patients");
    expect(rows.length).toBeGreaterThan(70);
    expect(new Set(rows.map((r) => r.name)).size).toBe(rows.length);
    expect(new Set(rows.map((r) => r.d.slice(5))).size).toBeGreaterThan(40);
    for (const r of rows) {
      expect(sexForFirstName(r.first_name)?.toLowerCase(), r.name).toBe(r.gender);
      expect(ageFromDob(r.d), r.name).toBe(r.age);
      if (/bypass graft/.test(r.past_surgical_history) && !/after bypass/.test(r.chief_complaint))
        expect(r.age).toBeGreaterThanOrEqual(55);
      if (/Coronary/.test(r.past_medical_history)) expect(r.age).toBeGreaterThanOrEqual(45);
      if (r.age < 30) expect(r.past_medical_history).toBe("None reported");
      expect(r.family_history).not.toMatch(/Non-contributory/);
      expect(r.occupation === "Retired").toBe(r.age >= 67);
      expect(r.emergency_contact_name).not.toBe(r.name);
    }
  });

  it("the legacy generator follows the same rules", async () => {
    await db.exec(
      "delete from patients; update bed_management set status='Available', current_patient_mrn=null",
    );
    await db.exec(
      "insert into bed_management(facility_name, room_number, bed_letter, status) select f, '9' || n, 'B', 'Available' from unnest(array['St. Jude Medical Center','City General Infirmary','County Health Pavilion','Srik Health Clinic']) f, generate_series(1,20) n",
    );
    for (let i = 0; i < 6; i++) await db.exec("select auto_admit_ghost_patient_legacy()");
    const rows = await q("select *, dob::text d from patients");
    expect(rows.length).toBeGreaterThan(12);
    for (const r of rows) {
      expect(sexForFirstName(r.first_name)?.toLowerCase()).toBe(r.gender);
      expect(ageFromDob(r.d)).toBe(r.age);
    }
  });

  it("admits a recall under the problem itself and gives a booked name a matching sex", async () => {
    await db.exec(`insert into fhir_appointments(patient_mrn, patient_name, status, facility_name, description, origin)
      values ('MRN-R1','Mary Jones','booked','Memorial Hospital',
        'Post-discharge follow-up for Severe chest pain for the last two hours','recall')`);
    await db.exec(
      "select admit_patient_from_appointment((select id from fhir_appointments limit 1))",
    );
    const [r] = await q(
      "select chief_complaint, gender, admission_source from patients where mrn='MRN-R1'",
    );
    expect(r).toEqual({
      chief_complaint: "Severe chest pain for the last two hours",
      gender: "female",
      admission_source: "recall",
    });
  });

  it("judges hemoglobin against the range for the patient's sex", async () => {
    await db.exec(`delete from patients; delete from lab_orders; delete from lab_results;
      insert into patients(mrn, name, status, facility_name, chief_complaint, gender, biological_sex, created_at)
      select 'L' || n, 'P', 'Admitted', 'Memorial Hospital',
        case when n % 3 = 0 then 'Post-discharge follow-up for ' else '' end || 'Severe chest pain for the last two hours',
        s, s, now() - interval '1 hour'
      from generate_series(1, 80) n, lateral (select case when n % 2 = 0 then 'male' else 'female' end s) x`);
    await db.exec("select generate_admission_workup()");
    await db.exec("update lab_orders set created_at = created_at - interval '5 minutes'");
    await db.exec("select generate_admission_workup()");
    const rows = await q(
      "select p.gender, r.result_value v, r.reference_range ref, r.flag from lab_results r join patients p on p.mrn = r.mrn",
    );
    expect(rows).toHaveLength(80);
    for (const r of rows) {
      const [lo, hi] = r.gender === "male" ? [13.5, 17.5] : [12, 15.5];
      expect(r.ref).toBe(`${lo.toFixed(1)}–${hi.toFixed(1)}`);
      const v = Number(r.v);
      expect(r.flag, `${r.gender} ${v}`).toBe(v < lo ? "LOW" : v > hi ? "HIGH" : "NORMAL");
    }
  });
});
