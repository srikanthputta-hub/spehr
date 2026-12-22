-- Network dashboard, step 1: durable hourly and daily history.
--
-- purge_simulation_data() removes per-patient rows after about 36 hours, so the network has no trend longer
-- than a day. These two small tables keep aggregates only (no patient identity) and are never purged: neither
-- is registered in data_retention_policies. Size: 120 hourly rows a day, a few hundred daily rows a day.
--
--   network_metrics_hourly     one row per facility per hour
--   network_metrics_daily_dim  daily totals by department, payer, alert rule and charge category
--
-- All buckets and days are UTC. Safe to run more than once.

CREATE TABLE IF NOT EXISTS public.network_metrics_hourly (
  bucket          timestamptz NOT NULL,          -- start of the hour the row describes
  facility_name   text        NOT NULL,
  -- state, read once when the hour closes (about two minutes past the next hour)
  beds            int,
  occupied        int,
  turnover        int,                           -- NULL when reconstructed: past bed states are not stored
  census          int,
  overdue         int,                           -- admitted and past target discharge
  ar_open         numeric,
  alerts_open     int,
  -- totals for the hour, re-counted for three hours so late rows are caught
  admissions      int     NOT NULL DEFAULT 0,
  recalls         int     NOT NULL DEFAULT 0,
  discharges      int     NOT NULL DEFAULT 0,
  los_hours_sum   numeric NOT NULL DEFAULT 0,
  invoices        int     NOT NULL DEFAULT 0,
  billed          numeric NOT NULL DEFAULT 0,
  collected       numeric NOT NULL DEFAULT 0,
  unspecified_dx  int     NOT NULL DEFAULT 0,    -- invoices whose primary diagnosis is ICD-10 R69
  med_orders      int     NOT NULL DEFAULT 0,
  lab_orders      int     NOT NULL DEFAULT 0,
  lab_critical    int     NOT NULL DEFAULT 0,
  rad_orders      int     NOT NULL DEFAULT 0,
  alerts          int     NOT NULL DEFAULT 0,
  -- true when the state columns were worked out afterwards from timestamps instead of read at the time
  approximate     boolean     NOT NULL DEFAULT false,
  captured_at     timestamptz NOT NULL DEFAULT now(),
  totals_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bucket, facility_name)
);
COMMENT ON TABLE public.network_metrics_hourly IS
  'Network dashboard history: one row per facility per UTC hour. Filled by nd_capture_hour(). Not purged.';
COMMENT ON COLUMN public.network_metrics_hourly.approximate IS
  'true = state columns were reconstructed from timestamps (backfill or a missed run), not read at the time.';

CREATE TABLE IF NOT EXISTS public.network_metrics_daily_dim (
  day            date    NOT NULL,
  facility_name  text    NOT NULL,
  dim            text    NOT NULL CHECK (dim IN ('department','payer','alert_rule','charge_category')),
  key            text    NOT NULL,
  metric         text    NOT NULL,
  value          numeric NOT NULL,
  captured_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, facility_name, dim, key, metric)
);
COMMENT ON TABLE public.network_metrics_daily_dim IS
  'Network dashboard history: daily totals by dimension, UTC days. Filled by nd_capture_day(). Not purged.';

CREATE INDEX IF NOT EXISTS idx_network_metrics_hourly_facility
  ON public.network_metrics_hourly (facility_name, bucket);
CREATE INDEX IF NOT EXISTS idx_network_metrics_daily_dim_dim
  ON public.network_metrics_daily_dim (dim, metric, day);

-- Range filters used by the capture job and the dashboard functions.
CREATE INDEX IF NOT EXISTS idx_patients_admission_time ON public.patients (admission_time);
CREATE INDEX IF NOT EXISTS idx_patients_discharge_time ON public.patients (discharge_time)
  WHERE discharge_time IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fhir_invoices_issued_at ON public.fhir_invoices (issued_at);

-- Read-only for the app roles, like the other analytics tables; only the capture functions write.
ALTER TABLE public.network_metrics_hourly    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.network_metrics_daily_dim ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS network_metrics_hourly_read ON public.network_metrics_hourly;
CREATE POLICY network_metrics_hourly_read ON public.network_metrics_hourly
  FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS network_metrics_daily_dim_read ON public.network_metrics_daily_dim;
CREATE POLICY network_metrics_daily_dim_read ON public.network_metrics_daily_dim
  FOR SELECT TO anon, authenticated USING (true);
REVOKE ALL ON public.network_metrics_hourly, public.network_metrics_daily_dim FROM anon, authenticated;
GRANT SELECT ON public.network_metrics_hourly, public.network_metrics_daily_dim TO anon, authenticated;
GRANT ALL ON public.network_metrics_hourly, public.network_metrics_daily_dim TO service_role;

-- Totals per facility and hour for p_from <= t < p_to, both on the hour. Every facility gets a row for every hour.
CREATE OR REPLACE FUNCTION public.nd_hour_totals(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (bucket timestamptz, facility_name text, admissions int, recalls int, discharges int,
  los_hours_sum numeric, invoices int, billed numeric, collected numeric, unspecified_dx int,
  med_orders int, lab_orders int, lab_critical int, rad_orders int, alerts int)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH ev AS (
    SELECT admission_time t, p.facility_name fac, 1 adm, (admission_source = 'recall')::int rec, 0 dis, 0::numeric los,
           0 inv, 0::numeric bil, 0::numeric col, 0 r69, 0 med, 0 lab, 0 crit, 0 rad, 0 al
      FROM patients p WHERE admission_time >= p_from AND admission_time < p_to
    UNION ALL
    SELECT discharge_time, p.facility_name, 0,0,1,
           coalesce(extract(epoch FROM discharge_time - admission_time)/3600, 0), 0,0,0,0,0,0,0,0,0
      FROM patients p WHERE discharge_time >= p_from AND discharge_time < p_to
    UNION ALL
    SELECT issued_at, i.facility_name, 0,0,0,0, 1, coalesce(total,0), 0,
           (primary_diagnosis_icd10 IS NOT DISTINCT FROM 'R69')::int, 0,0,0,0,0
      FROM fhir_invoices i WHERE issued_at >= p_from AND issued_at < p_to
    UNION ALL
    SELECT n.payment_date, i.facility_name, 0,0,0,0,0,0, coalesce(n.amount,0), 0,0,0,0,0,0
      FROM fhir_payment_notices n JOIN fhir_invoices i ON i.id = n.invoice_id
     WHERE n.payment_date >= p_from AND n.payment_date < p_to
    UNION ALL
    SELECT o.created_at, o.facility_name, 0,0,0,0,0,0,0,0, 1,0,0,0,0
      FROM medication_orders o WHERE o.created_at >= p_from AND o.created_at < p_to
    UNION ALL
    SELECT o.created_at, o.facility_name, 0,0,0,0,0,0,0,0, 0,1,0,0,0
      FROM lab_orders o WHERE o.created_at >= p_from AND o.created_at < p_to
    UNION ALL
    SELECT r.created_at, p.facility_name, 0,0,0,0,0,0,0,0, 0,0,1,0,0          -- lab_results carries no facility
      FROM lab_results r JOIN patients p ON p.mrn = r.mrn
     WHERE r.created_at >= p_from AND r.created_at < p_to AND upper(r.flag) = 'CRITICAL'
    UNION ALL
    SELECT o.created_at, o.facility_name, 0,0,0,0,0,0,0,0, 0,0,0,1,0
      FROM radiology_orders o WHERE o.created_at >= p_from AND o.created_at < p_to
    UNION ALL
    SELECT a.created_at, a.facility_name, 0,0,0,0,0,0,0,0, 0,0,0,0,1
      FROM clinical_safety_alerts a WHERE a.created_at >= p_from AND a.created_at < p_to
  )
  SELECT h, f.facility_name, coalesce(sum(adm),0)::int, coalesce(sum(rec),0)::int, coalesce(sum(dis),0)::int,
         round(coalesce(sum(los),0), 3), coalesce(sum(inv),0)::int, coalesce(sum(bil),0), coalesce(sum(col),0),
         coalesce(sum(r69),0)::int, coalesce(sum(med),0)::int, coalesce(sum(lab),0)::int,
         coalesce(sum(crit),0)::int, coalesce(sum(rad),0)::int, coalesce(sum(al),0)::int
    FROM generate_series(p_from, p_to - interval '1 hour', interval '1 hour') h
   CROSS JOIN facility_profiles f
    LEFT JOIN ev ON ev.fac = f.facility_name AND ev.t >= h AND ev.t < h + interval '1 hour'
   GROUP BY 1, 2
$$;

-- APPROXIMATE state at the end of each hour, worked out from timestamps. Used for the backfill and for hours a
-- missed run skipped. Bed count is today's; occupied beds are taken as the census; turnover is unknown.
CREATE OR REPLACE FUNCTION public.nd_hour_state_approx(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (bucket timestamptz, facility_name text, beds int, occupied int, turnover int, census int,
  overdue int, ar_open numeric, alerts_open int)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH hours AS (
    SELECT h, h + interval '1 hour' AS e
      FROM generate_series(p_from, p_to - interval '1 hour', interval '1 hour') h
  )
  SELECT h.h, f.facility_name, b.n, c.n, NULL::int, c.n, c.late, coalesce(i.amt, 0), a.n
    FROM hours h CROSS JOIN facility_profiles f
   CROSS JOIN LATERAL (SELECT count(*)::int n FROM bed_management x WHERE x.facility_name = f.facility_name) b
   CROSS JOIN LATERAL (
     SELECT count(*)::int n, count(*) FILTER (WHERE target_discharge_at < h.e)::int late
       FROM patients p WHERE p.facility_name = f.facility_name AND p.admission_time <= h.e
        AND (p.discharge_time > h.e OR (p.discharge_time IS NULL AND p.status = 'Admitted'))) c
   CROSS JOIN LATERAL (
     SELECT sum(total) amt FROM fhir_invoices x WHERE x.facility_name = f.facility_name AND x.issued_at <= h.e
        AND (x.status = 'issued' OR x.paid_at > h.e)) i
   CROSS JOIN LATERAL (
     SELECT count(*)::int n FROM clinical_safety_alerts x WHERE x.facility_name = f.facility_name
        AND x.created_at <= h.e AND (x.status = 'Pending Review' OR x.decided_at > h.e)) a
$$;

-- Hourly job. Writes the hour just ended and re-counts the totals of the two before it. State columns are written
-- once: running it again changes totals only, never adds rows.
CREATE OR REPLACE FUNCTION public.nd_capture_hour()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_to   timestamptz := date_trunc('hour', now());
  v_from timestamptz := v_to - interval '3 hours';
  v_n    int;
BEGIN
  WITH live AS (
    SELECT f.facility_name, b.beds, b.occupied, b.turnover, c.census, c.overdue,
           coalesce(i.amt, 0) AS ar_open, a.n AS alerts_open
      FROM facility_profiles f
     CROSS JOIN LATERAL (
       SELECT count(*)::int beds, count(*) FILTER (WHERE status = 'Occupied')::int occupied,
              count(*) FILTER (WHERE status NOT IN ('Occupied','Available'))::int turnover
         FROM bed_management x WHERE x.facility_name = f.facility_name) b
     CROSS JOIN LATERAL (
       SELECT count(*)::int census, count(*) FILTER (WHERE target_discharge_at < now())::int overdue
         FROM patients x WHERE x.facility_name = f.facility_name AND x.status = 'Admitted') c
     CROSS JOIN LATERAL (
       SELECT sum(total) amt FROM fhir_invoices x
        WHERE x.facility_name = f.facility_name AND x.status = 'issued') i
     CROSS JOIN LATERAL (
       SELECT count(*)::int n FROM clinical_safety_alerts x
        WHERE x.facility_name = f.facility_name AND x.status = 'Pending Review') a
  ), state AS (
    SELECT v_to - interval '1 hour' AS bucket, l.*, false AS approximate FROM live l
    UNION ALL
    SELECT s.bucket, s.facility_name, s.beds, s.occupied, s.turnover, s.census, s.overdue, s.ar_open,
           s.alerts_open, true
      FROM nd_hour_state_approx(v_from, v_to - interval '1 hour') s
  )
  INSERT INTO network_metrics_hourly AS m (
    bucket, facility_name, beds, occupied, turnover, census, overdue, ar_open, alerts_open, approximate,
    admissions, recalls, discharges, los_hours_sum, invoices, billed, collected, unspecified_dx,
    med_orders, lab_orders, lab_critical, rad_orders, alerts)
  SELECT t.bucket, t.facility_name, s.beds, s.occupied, s.turnover, s.census, s.overdue, s.ar_open, s.alerts_open,
         s.approximate, t.admissions, t.recalls, t.discharges, t.los_hours_sum, t.invoices, t.billed, t.collected,
         t.unspecified_dx, t.med_orders, t.lab_orders, t.lab_critical, t.rad_orders, t.alerts
    FROM nd_hour_totals(v_from, v_to) t
    JOIN state s USING (bucket, facility_name)
  ON CONFLICT (bucket, facility_name) DO UPDATE SET
    admissions = EXCLUDED.admissions, recalls = EXCLUDED.recalls, discharges = EXCLUDED.discharges,
    los_hours_sum = EXCLUDED.los_hours_sum, invoices = EXCLUDED.invoices, billed = EXCLUDED.billed,
    collected = EXCLUDED.collected, unspecified_dx = EXCLUDED.unspecified_dx, med_orders = EXCLUDED.med_orders,
    lab_orders = EXCLUDED.lab_orders, lab_critical = EXCLUDED.lab_critical, rad_orders = EXCLUDED.rad_orders,
    alerts = EXCLUDED.alerts, totals_at = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- Backfill: hours before now that have no row yet, from the rows the purge has not removed. Totals are real counts;
-- every state column is APPROXIMATE (see nd_hour_state_approx) and the rows are flagged so. Existing rows are kept.
-- Capped at 24 hours: older discharges may already be purged.
CREATE OR REPLACE FUNCTION public.nd_backfill_hours(p_hours int DEFAULT 24)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_to   timestamptz := date_trunc('hour', now());
  v_from timestamptz := v_to - make_interval(hours => least(greatest(p_hours, 1), 24));
  v_n    int;
BEGIN
  INSERT INTO network_metrics_hourly (
    bucket, facility_name, beds, occupied, turnover, census, overdue, ar_open, alerts_open, approximate,
    admissions, recalls, discharges, los_hours_sum, invoices, billed, collected, unspecified_dx,
    med_orders, lab_orders, lab_critical, rad_orders, alerts)
  SELECT t.bucket, t.facility_name, s.beds, s.occupied, s.turnover, s.census, s.overdue, s.ar_open, s.alerts_open,
         true, t.admissions, t.recalls, t.discharges, t.los_hours_sum, t.invoices, t.billed, t.collected,
         t.unspecified_dx, t.med_orders, t.lab_orders, t.lab_critical, t.rad_orders, t.alerts
    FROM nd_hour_totals(v_from, v_to) t
    JOIN nd_hour_state_approx(v_from, v_to) s USING (bucket, facility_name)
  ON CONFLICT (bucket, facility_name) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- Daily job: yesterday's totals by dimension (UTC day). Re-running replaces the day. A day that is unfinished, or old
-- enough for the purge to have removed part of it, is left alone so a good row is never overwritten by a partial one.
CREATE OR REPLACE FUNCTION public.nd_capture_day(p_day date DEFAULT NULL)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_day  date := coalesce(p_day, (now() AT TIME ZONE 'UTC')::date - 1);
  v_from timestamptz := v_day::timestamp AT TIME ZONE 'UTC';
  v_to   timestamptz := (v_day + 1)::timestamp AT TIME ZONE 'UTC';
  v_n    int;
BEGIN
  IF v_to > now() OR v_from < now() - interval '28 hours' THEN
    RAISE NOTICE 'nd_capture_day: % is not a complete day in the live tables, skipped', v_day;
    RETURN 0;
  END IF;

  DELETE FROM network_metrics_daily_dim WHERE day = v_day;

  INSERT INTO network_metrics_daily_dim (day, facility_name, dim, key, metric, value)
  WITH adm AS (
    SELECT facility_name fac, coalesce(assigned_department, 'Not recorded') dept,
           coalesce(insurance_provider, 'Not recorded') payer, (admission_source = 'recall') recall
      FROM patients WHERE admission_time >= v_from AND admission_time < v_to
  ), dis AS (
    SELECT p.facility_name fac, coalesce(p.assigned_department, 'Not recorded') dept,
           coalesce(p.insurance_provider, 'Not recorded') payer,
           extract(epoch FROM p.discharge_time - p.admission_time)/3600 los, i.id inv, i.total,
           (i.primary_diagnosis_icd10 = 'R69') r69
      FROM patients p LEFT JOIN fhir_invoices i ON i.mrn = p.mrn AND i.discharged_at = p.discharge_time
     WHERE p.discharge_time >= v_from AND p.discharge_time < v_to
  ), a AS (
    SELECT fac, d.dim, d.key, count(*) admissions, count(*) FILTER (WHERE recall) recalls
      FROM adm CROSS JOIN LATERAL (VALUES ('department', dept), ('payer', payer)) d(dim, key) GROUP BY 1,2,3
  ), g AS (
    SELECT fac, d.dim, d.key, count(*) discharges, sum(los) los_hours_sum, count(inv) invoices, sum(total) billed,
           count(*) FILTER (WHERE r69) unspecified_dx
      FROM dis CROSS JOIN LATERAL (VALUES ('department', dept), ('payer', payer)) d(dim, key) GROUP BY 1,2,3
  ), rows AS (
    SELECT fac, a.dim, a.key, m.metric, m.value::numeric FROM a
     CROSS JOIN LATERAL (VALUES ('admissions', admissions), ('recalls', recalls)) m(metric, value)
    UNION ALL
    SELECT fac, g.dim, g.key, m.metric, m.value FROM g
     CROSS JOIN LATERAL (VALUES ('discharges', discharges::numeric), ('los_hours_sum', round(los_hours_sum, 3)),
       ('invoices', invoices), ('billed', billed), ('unspecified_dx', unspecified_dx)) m(metric, value)
    UNION ALL
    SELECT facility_name, 'alert_rule', coalesce(rule_id, 'Not recorded'), 'alerts', count(*)
      FROM clinical_safety_alerts WHERE created_at >= v_from AND created_at < v_to GROUP BY 1,3
    UNION ALL
    SELECT i.facility_name, 'charge_category', coalesce(c.category, 'Not recorded'), 'amount', sum(c.amount)
      FROM fhir_charge_items c JOIN fhir_invoices i ON i.id = c.invoice_id
     WHERE i.issued_at >= v_from AND i.issued_at < v_to GROUP BY 1,3
  )
  SELECT v_day, fac, dim, key, metric, value FROM rows WHERE fac IS NOT NULL AND value <> 0;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- Internal: only the owner (pg_cron) and the service role may run these.
REVOKE ALL ON FUNCTION public.nd_hour_totals(timestamptz, timestamptz)       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.nd_hour_state_approx(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.nd_capture_hour()        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.nd_backfill_hours(int)   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.nd_capture_day(date)     FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nd_hour_totals(timestamptz, timestamptz),
  public.nd_hour_state_approx(timestamptz, timestamptz), public.nd_capture_hour(),
  public.nd_backfill_hours(int), public.nd_capture_day(date) TO service_role;

-- BACKFILL (approximate): the last 24 hours, plus yesterday's detail if it is still complete in the live tables.
SELECT public.nd_backfill_hours(24);
SELECT public.nd_capture_day();

-- Minute 2 and 12 avoid the purge at 7, 22, 37 and 52. cron.schedule() replaces a job of the same name.
SELECT cron.schedule('network-metrics-hourly', '2 * * * *',  $$SELECT public.nd_capture_hour();$$);
SELECT cron.schedule('network-metrics-daily',  '12 0 * * *', $$SELECT public.nd_capture_day();$$);
