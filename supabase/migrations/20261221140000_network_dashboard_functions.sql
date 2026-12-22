-- Network dashboard, phase 1: the read functions behind the Executive overview and Capacity and flow pages.
--
-- Each returns one small aggregate as jsonb, so the browser never downloads patient rows to draw a chart. The only
-- function that returns patient identity is nd_patients (the drill-through list), limited to 50 rows a call.
-- Read-only, STABLE, and well inside the 3-second statement timeout of the anon role. Windows stop at 28 hours:
-- older discharges and invoices are partly purged. Longer ranges come from network_metrics_hourly, not from here.
-- Hour offsets ("h") are rolling: 0 is the 60 minutes before as_of. Safe to run more than once.

-- Current state: beds, inpatients, open receivables, alerts, follow-up visits due.
CREATE OR REPLACE FUNCTION public.nd_now()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'as_of', now(),
    'beds', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT facility_name fac, count(*) total, count(*) FILTER (WHERE status = 'Occupied') occupied,
             count(*) FILTER (WHERE status NOT IN ('Occupied','Available')) turnover
        FROM bed_management GROUP BY 1) x),
    'census', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT facility_name fac, coalesce(assigned_department, 'Not recorded') dept,
             coalesce(insurance_provider, 'Not recorded') payer,
             greatest(floor(extract(epoch FROM now() - admission_time)/3600), 0)::int hrs,
             count(*) n, count(*) FILTER (WHERE target_discharge_at < now()) late
        FROM patients WHERE status = 'Admitted' GROUP BY 1,2,3,4) x),
    'ar', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT facility_name fac, count(*) n, coalesce(sum(total), 0) amt
        FROM fhir_invoices WHERE status = 'issued' GROUP BY 1) x),
    'alerts', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT facility_name fac, count(*) FILTER (WHERE status = 'Pending Review') open,
             count(*) FILTER (WHERE created_at > now() - interval '24 hours') raised_24h
        FROM clinical_safety_alerts
       WHERE status = 'Pending Review' OR created_at > now() - interval '24 hours' GROUP BY 1) x),
    'booked_24h', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT facility_name fac, count(*) n FROM fhir_appointments
       WHERE status = 'booked' AND start_time >= now() AND start_time < now() + interval '24 hours' GROUP BY 1) x))
$$;

-- Admissions, discharges, stay and billing by hour, facility, department and payer. Zero counts are left out.
-- Billing belongs to the discharge it was raised for, so billed and discharges always describe the same patients.
CREATE OR REPLACE FUNCTION public.nd_flow_cube(p_hours int DEFAULT 24)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH b AS (SELECT now() - make_interval(hours => least(greatest(coalesce(p_hours, 24), 1), 28)) f),
  adm AS (
    SELECT greatest(floor(extract(epoch FROM now() - admission_time)/3600), 0)::int h, facility_name fac,
           coalesce(assigned_department, 'Not recorded') dept, coalesce(insurance_provider, 'Not recorded') payer,
           count(*) adm, nullif(count(*) FILTER (WHERE admission_source = 'recall'), 0) recall
      FROM b, patients WHERE admission_time > b.f AND facility_name IS NOT NULL GROUP BY 1,2,3,4),
  dis AS (
    SELECT greatest(floor(extract(epoch FROM now() - p.discharge_time)/3600), 0)::int h, p.facility_name fac,
           coalesce(p.assigned_department, 'Not recorded') dept, coalesce(p.insurance_provider, 'Not recorded') payer,
           count(DISTINCT p.id) dis, nullif(count(i.id), 0) inv, sum(i.total) billed,
           nullif(count(*) FILTER (WHERE i.primary_diagnosis_icd10 = 'R69'), 0) r69,
           round(sum(extract(epoch FROM p.discharge_time - p.admission_time))/3600, 2) los_sum
      FROM b JOIN patients p ON p.discharge_time > b.f
      LEFT JOIN fhir_invoices i ON i.mrn = p.mrn AND i.discharged_at = p.discharge_time
     WHERE p.facility_name IS NOT NULL GROUP BY 1,2,3,4)
  SELECT jsonb_build_object('as_of', now(), 'rows', coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(x))), '[]'))
    FROM (SELECT * FROM adm FULL JOIN dis USING (h, fac, dept, payer)) x
$$;

-- Patients in a bed at each hour mark, newest first: {"fac": "...", "n": [now, 1 hour ago, ...]}.
CREATE OR REPLACE FUNCTION public.nd_census_series(p_hours int DEFAULT 28)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH marks AS (
    SELECT h, now() - make_interval(hours => h) t
      FROM generate_series(0, least(greatest(coalesce(p_hours, 28), 1), 28)) h),
  c AS (
    SELECT f.facility_name fac, m.h, count(p.id) n
      FROM marks m CROSS JOIN facility_profiles f
      LEFT JOIN patients p ON p.facility_name = f.facility_name AND p.admission_time <= m.t
       AND (p.discharge_time > m.t OR (p.discharge_time IS NULL AND p.status = 'Admitted'))
     GROUP BY 1, 2)
  SELECT jsonb_build_object('as_of', now(), 'series', coalesce(jsonb_agg(s), '[]'))
    FROM (SELECT fac, jsonb_agg(n ORDER BY h) n FROM c GROUP BY 1) s
$$;

-- Patient records retired per UTC day, finished days only. Definer rights are needed: retired_mrns has no app policy.
CREATE OR REPLACE FUNCTION public.nd_completed_per_day(p_days int DEFAULT 90)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH d AS (
    SELECT (retired_at AT TIME ZONE 'UTC')::date AS day, count(*) n FROM retired_mrns
     WHERE retired_at >= (date_trunc('day', now() AT TIME ZONE 'UTC')
             - make_interval(days => least(greatest(coalesce(p_days, 90), 1), 366))) AT TIME ZONE 'UTC'
       AND retired_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
     GROUP BY 1)
  SELECT jsonb_build_object('as_of', now(),
    'days', coalesce(jsonb_agg(jsonb_build_object('day', day, 'n', n) ORDER BY day), '[]')) FROM d
$$;

-- Drill-through: admitted patients matching the filters, past target first, then longest in bed.
CREATE OR REPLACE FUNCTION public.nd_patients(
  p_facilities text[] DEFAULT NULL, p_department text DEFAULT NULL, p_payer text DEFAULT NULL,
  p_limit int DEFAULT 50, p_offset int DEFAULT 0)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH m AS (
    SELECT mrn, coalesce(nullif(name, ''), nullif(concat_ws(' ', first_name, last_name), ''), 'Unknown') AS name,
           facility_name fac, room, coalesce(assigned_department, 'Not recorded') dept,
           coalesce(insurance_provider, 'Not recorded') payer,
           round(extract(epoch FROM now() - admission_time)/3600, 1) hrs,
           coalesce(target_discharge_at < now(), false) late
      FROM patients
     WHERE status = 'Admitted' AND (p_facilities IS NULL OR facility_name = ANY (p_facilities))),
  f AS (
    SELECT * FROM m WHERE (p_department IS NULL OR dept = p_department) AND (p_payer IS NULL OR payer = p_payer)),
  page AS (
    SELECT * FROM f ORDER BY late DESC, hrs DESC, mrn
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 50) OFFSET greatest(coalesce(p_offset, 0), 0))
  SELECT jsonb_build_object('as_of', now(), 'total', (SELECT count(*) FROM f),
    'rows', (SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY late DESC, hrs DESC, mrn), '[]') FROM page))
$$;

REVOKE ALL ON FUNCTION public.nd_now()                  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nd_flow_cube(int)         FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nd_census_series(int)     FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nd_completed_per_day(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nd_patients(text[], text, text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.nd_now(), public.nd_flow_cube(int), public.nd_census_series(int),
  public.nd_completed_per_day(int), public.nd_patients(text[], text, text, int, int)
  TO anon, authenticated, service_role;
