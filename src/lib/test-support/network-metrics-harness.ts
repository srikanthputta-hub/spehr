/**
 * Harness for the network dashboard SQL: the Supabase roles, a pg_cron stub and the columns the functions read, then
 * a small network with fixed, hand-countable events. Times are relative to `now()` so the functions' own windows apply.
 */
export const NETWORK_METRICS_SCHEMA = `
  create role anon; create role authenticated; create role service_role;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create schema cron;
  create table cron.job(jobname text primary key, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$
    insert into cron.job values (n, s, c)
      on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command;
    select 1::bigint $$;
  create table facility_profiles(facility_name text primary key, specialty_label text, enabled bool default true,
    sort_order int);
  create table bed_management(id uuid primary key default gen_random_uuid(), facility_name text, room_number text,
    bed_letter text, status text, current_patient_mrn text);
  create table patients(id uuid primary key default gen_random_uuid(), mrn text unique, name text, first_name text,
    last_name text, age int, gender text, room text, chief_complaint text, status text, facility_name text,
    assigned_department text, insurance_provider text, admission_source text, admission_time timestamptz,
    discharge_time timestamptz, target_discharge_at timestamptz);
  create table fhir_invoices(id uuid primary key default gen_random_uuid(), mrn text, facility_name text, status text,
    total numeric, issued_at timestamptz, paid_at timestamptz, discharged_at timestamptz,
    primary_diagnosis_icd10 text);
  create table fhir_payment_notices(id uuid primary key default gen_random_uuid(), invoice_id uuid, amount numeric,
    payment_date timestamptz);
  create table fhir_charge_items(id uuid primary key default gen_random_uuid(), invoice_id uuid, category text,
    amount numeric);
  create table medication_orders(id uuid primary key default gen_random_uuid(), facility_name text,
    created_at timestamptz);
  create table lab_orders(id uuid primary key default gen_random_uuid(), facility_name text, created_at timestamptz);
  create table lab_results(id uuid primary key default gen_random_uuid(), mrn text, flag text, created_at timestamptz);
  create table radiology_orders(id uuid primary key default gen_random_uuid(), facility_name text,
    created_at timestamptz);
  create table clinical_safety_alerts(id uuid primary key default gen_random_uuid(), facility_name text, status text,
    rule_id text, created_at timestamptz, decided_at timestamptz);
  create table fhir_appointments(id uuid primary key default gen_random_uuid(), facility_name text, status text,
    start_time timestamptz);
  create table retired_mrns(mrn text primary key, retired_at timestamptz not null default now());
`;

/** hr = start of the current hour. Every event sits mid-hour, so it can never straddle a bucket. */
export const NETWORK_METRICS_SEED = `
  insert into facility_profiles values ('Alpha','A',true,1),('Beta','B',false,2);
  insert into bed_management(facility_name, room_number, bed_letter, status)
    select f, (100+i)::text, 'A', case when i <= o then 'Occupied' when i = o+1 then 'Dirty' else 'Available' end
      from (values ('Alpha',2),('Beta',1)) x(f,o), generate_series(1,5) i;
  -- two inpatients at Alpha (one past target), one at Beta without a department
  insert into patients(mrn,name,age,gender,room,status,facility_name,assigned_department,insurance_provider,
      admission_source,admission_time,discharge_time,target_discharge_at)
  select m,'Patient '||m,40,'female','101-A',s,f,d,p,src,
      date_trunc('hour',now()) - a*interval '1 hour' + interval '30 min',
      date_trunc('hour',now()) - r*interval '1 hour' + interval '30 min',
      date_trunc('hour',now()) + t*interval '1 hour'
  from (values
    ('A1','Admitted','Alpha','Cardiology','Aetna','recall',  1::numeric, null::numeric,  9),
    ('A2','Admitted','Alpha','Cardiology','Cigna', null,     6, null, -1),
    ('B1','Admitted','Beta',  null,       'Aetna', null,     2, null,  9),
    ('A3','Discharged','Alpha','Oncology','Aetna', null,    10,  2, -3),
    ('A4','Discharged','Alpha','Cardiology','Cigna','recall',9,  1, -3),
    ('B2','Discharged','Beta','Oncology','Cigna', null,     20, 14, -14),
    ('OLD','Discharged','Beta','Oncology','Cigna', null,   160,150, -150)
  ) v(m,s,f,d,p,src,a,r,t);
  insert into fhir_invoices(mrn,facility_name,status,total,issued_at,paid_at,discharged_at,primary_diagnosis_icd10)
  select p.mrn,p.facility_name,x.st,x.tot,p.discharge_time,
         case when x.st='balanced' then p.discharge_time + interval '3 hours' end,p.discharge_time,x.dx
    from patients p join (values ('A3','issued',100,'R69'),('A4','issued',250.5,'I10'),('B2','balanced',400,null))
      x(m,st,tot,dx) on x.m = p.mrn;
  insert into fhir_payment_notices(invoice_id,amount,payment_date) select id,total,paid_at from fhir_invoices
    where paid_at is not null;
  insert into fhir_charge_items(invoice_id,category,amount) select id,'room',total from fhir_invoices;
  insert into medication_orders(facility_name,created_at) select 'Alpha', date_trunc('hour',now()) - interval '30 min'
    from generate_series(1,3);
  insert into lab_results(mrn,flag,created_at) values ('A1','CRITICAL',date_trunc('hour',now()) - interval '30 min'),
    ('A1','HIGH',date_trunc('hour',now()) - interval '30 min');
  insert into clinical_safety_alerts(facility_name,status,rule_id,created_at,decided_at) values
    ('Alpha','Pending Review','rule4-sepsis',date_trunc('hour',now()) - interval '30 min',null),
    ('Beta','Rejected','rule3-high-acuity',date_trunc('hour',now()) - interval '90 min',
      date_trunc('hour',now()) - interval '89 min');
  insert into fhir_appointments(facility_name,status,start_time) values ('Alpha','booked',now()+interval '3 hours'),
    ('Alpha','cancelled',now()+interval '3 hours'),('Beta','booked',now()+interval '30 hours');
  insert into retired_mrns select 'R'||i, now() - interval '3 days' from generate_series(1,4) i;
`;
