-- Network dashboard, phase 3: the read functions behind the 7-day and 30-day windows.
--
-- The live tables are complete for about 28 hours only, so these read the snapshot tables of 20261221130000:
-- network_metrics_hourly and network_metrics_daily_dim. Same rules as phases 1 and 2: one small aggregate as jsonb, no
-- patient identity, read-only, STABLE, inside the 3-second statement timeout of the anon role.
-- Neither fills a gap or scales a short history up: both report the span they really cover, and the page says so.
-- Safe to run more than once.

-- Hourly snapshots per facility, grouped into buckets on UTC boundaries.
--   from, to:      the span that has data; both null when there is none
--   hours:         hours with data inside it, approx_hours of them with reconstructed state (see the capture job)
--   step:          bucket size in hours: 1 up to 48 hours of history, 6 up to 7 days, else 24
--   points:        census, beds, occupied and overdue are averages over the bucket; ar_open and alerts_open are the
--                  last value in it; the rest are totals. hrs = hours with data, below step in an unfinished bucket.
--   prior:         totals of the same number of days before the window, with the hours they cover
CREATE OR REPLACE FUNCTION public.nd_history(p_days int DEFAULT 7)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH w AS (
    SELECT d, t, t - make_interval(days => d) f FROM (
      SELECT least(greatest(coalesce(p_days, 7), 1), 30) d, date_trunc('hour', now()) t) x),
  h AS MATERIALIZED (
    SELECT m.* FROM w JOIN network_metrics_hourly m ON m.bucket >= w.f AND m.bucket < w.t),
  span AS (
    SELECT min(bucket) f, max(bucket) + interval '1 hour' t, count(DISTINCT bucket) hours,
           count(DISTINCT bucket) FILTER (WHERE approximate) approx FROM h),
  g AS (
    SELECT CASE WHEN t - f <= interval '48 hours' THEN 1 WHEN t - f <= interval '7 days' THEN 6 ELSE 24 END step
      FROM span),
  points AS (
    SELECT date_bin(make_interval(hours => g.step), bucket, timestamptz '2000-01-01 00:00:00+00') t,
           facility_name fac, count(*) hrs,
           round(avg(census), 2) census, max(census) census_max, round(avg(beds), 2) beds,
           round(avg(occupied), 2) occupied, round(avg(overdue), 2) overdue,
           (array_agg(ar_open ORDER BY bucket DESC))[1] ar_open,
           (array_agg(alerts_open ORDER BY bucket DESC))[1] alerts_open,
           sum(admissions) adm, sum(recalls) recall, sum(discharges) dis, sum(los_hours_sum) los_sum,
           sum(invoices) inv, sum(billed) billed, sum(collected) collected, sum(unspecified_dx) r69,
           sum(med_orders) med, sum(lab_orders) lab, sum(rad_orders) rad, sum(lab_critical) critical,
           sum(alerts) alerts
      FROM h CROSS JOIN g GROUP BY 1, 2),
  prior AS (
    SELECT facility_name fac, count(*) hrs, sum(admissions) adm, sum(discharges) dis, sum(billed) billed,
           sum(med_orders) med, sum(lab_orders) lab, sum(rad_orders) rad, sum(alerts) alerts
      FROM w JOIN network_metrics_hourly m ON m.bucket >= w.f - make_interval(days => w.d) AND m.bucket < w.f
     GROUP BY 1)
  SELECT jsonb_build_object(
    'as_of', now(), 'days', w.d, 'from', span.f, 'to', span.t, 'hours', span.hours, 'approx_hours', span.approx,
    'step', g.step,
    'points', (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.t, p.fac), '[]') FROM points p),
    'prior', (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.fac), '[]') FROM prior p))
    FROM w, span, g
$$;

-- Daily snapshots by department, payer, alert rule and charge category, added up over the finished UTC days of the
-- window. `m` holds the metrics the dimension has, e.g. {"admissions": 41, "billed": 38210.5}.
CREATE OR REPLACE FUNCTION public.nd_history_dims(p_days int DEFAULT 7)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH w AS (
    SELECT least(greatest(coalesce(p_days, 7), 1), 30) d, (now() AT TIME ZONE 'UTC')::date today),
  x AS MATERIALIZED (
    SELECT m.* FROM w JOIN network_metrics_daily_dim m ON m.day >= w.today - w.d AND m.day < w.today),
  s AS (SELECT dim, key, facility_name fac, metric, sum(value) v FROM x GROUP BY 1, 2, 3, 4),
  r AS (SELECT dim, key, fac, jsonb_object_agg(metric, v) m FROM s GROUP BY 1, 2, 3)
  SELECT jsonb_build_object(
    'as_of', now(), 'days', w.d,
    'first_day', (SELECT min(day) FROM x), 'last_day', (SELECT max(day) FROM x),
    'days_covered', (SELECT count(DISTINCT day) FROM x),
    'rows', (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.dim, r.key, r.fac), '[]') FROM r))
    FROM w
$$;

REVOKE ALL ON FUNCTION public.nd_history(int)      FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nd_history_dims(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.nd_history(int), public.nd_history_dims(int) TO anon, authenticated, service_role;
