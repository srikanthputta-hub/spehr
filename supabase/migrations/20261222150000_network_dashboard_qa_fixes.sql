-- Network dashboard: corrections from an independent check of the figures. Replaces four read functions of phases 1
-- and 2 (20261221140000, 20261222100000) under the same rules: one small aggregate as jsonb, no patient identity,
-- read-only, STABLE, inside the 3-second statement timeout of the anon role. Nothing is removed from what they return.
--   nd_now          says when the alerts on record begin
--   nd_orders_cube  most-ordered lists hold for every facility and window and add up; one name per drug; unflagged results
--   nd_revenue_cube automatic payments for each window
--   nd_terminology  counts uses that name a set in their config; says when alerts and suggestions begin
-- Safe to run more than once.

-- Current state: beds, inpatients, open receivables, alerts, follow-up visits due.
-- since.alert is the first alert on record, so a page can say when "24 hours" really covers less.
CREATE OR REPLACE FUNCTION public.nd_now()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'as_of', now(),
    'since', jsonb_build_object('alert', (SELECT min(created_at) FROM clinical_safety_alerts)),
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

-- Orders and results by hour, facility, department and payer (zero counts are left out), what is ordered most, and
-- the median turnaround of each kind over the whole range.
--   rows:   a result whose flag is missing or not one of the four known ones counts as unflagged, so the five flags
--           add up to the results
--   items:  a drug, test or modality that is in the top 20 of any facility, or of the network, in any of the three
--           windows is listed for every facility; the rest of each facility is one row "Other". So a top 10 is right
--           for one facility and for the network, and the rows add up to the orders of that facility.
CREATE OR REPLACE FUNCTION public.nd_orders_cube(p_hours int DEFAULT 24)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH b AS (SELECT now() - make_interval(hours => least(greatest(coalesce(p_hours, 24), 1), 28)) f),
  med AS (
    SELECT m.created_at, m.administered_at, m.facility_name, coalesce(m.patient_mrn, m.mrn) mrn,
           lower(btrim(coalesce(m.rxnorm_display, m.medication, m.drug, 'Not recorded'))) raw
      FROM b, medication_orders m WHERE m.created_at > b.f),
  -- One name per drug: strength, form and salt go, so "Atorvastatin 80 mg" and "atorvastatin calcium" are both
  -- Atorvastatin. A combination is cleaned part by part and sorted. A mineral keeps its salt: potassium chloride is
  -- not "Potassium". By name because most orders carry no ingredient_rxcui.
  drug AS (
    SELECT d.raw, (
      SELECT initcap(string_agg(CASE WHEN s.part ~ '^(sodium|potassium|calcium|magnesium|ammonium|ferrous|ferric|zinc|lithium|aluminum|silver)\M'
                 THEN s.part
               ELSE regexp_replace(s.part, '(,?\s+(hydrochloride|dihydrochloride|hydrobromide|bromide|chloride|sulfate|bisulfate|sodium|disodium|potassium|calcium|magnesium|besylate|mesylate|maleate|fumarate|phosphate|citrate|tartrate|bitartrate|succinate|acetate|benzoate|nitrate|gluconate|lactate|tromethamine|benzathine|procaine|anhydrous|monohydrate|dihydrate|trihydrate|porcine))+$', '')
               END, ' / ' ORDER BY s.part))
        FROM (SELECT regexp_replace(btrim(x), '\s+[0-9].*$', '') part
                FROM regexp_split_to_table(regexp_replace(d.raw, '-(clavulanate|sulbactam|tazobactam)', ' / \1', 'g'),
                       '\s+/\s+') x) s) k
      FROM (SELECT DISTINCT raw FROM med) d),
  ev AS (
    SELECT med.created_at at, 'med' t, med.facility_name fac, med.mrn, drug.k,
           extract(epoch FROM med.administered_at - med.created_at) secs
      FROM med JOIN drug USING (raw)
    UNION ALL
    SELECT o.created_at, 'lab', o.facility_name, o.patient_mrn, coalesce(o.test_type, 'Not recorded'),
           extract(epoch FROM o.resulted_at - o.created_at)
      FROM b, lab_orders o WHERE o.created_at > b.f
    UNION ALL
    SELECT o.created_at, 'rad', o.facility_name, o.patient_mrn, coalesce(o.modality, 'Not recorded'),
           extract(epoch FROM o.resulted_at - coalesce(o.ordered_at, o.created_at))
      FROM b, radiology_orders o WHERE o.created_at > b.f
    UNION ALL
    SELECT r.created_at, CASE WHEN lower(r.flag) IN ('normal', 'low', 'high', 'critical') THEN lower(r.flag)
             ELSE 'unflagged' END, NULL, r.mrn, NULL, NULL
      FROM b, lab_results r WHERE r.created_at > b.f),
  x AS (
    SELECT greatest(floor(extract(epoch FROM now() - ev.at)/3600), 0)::int h, ev.t, ev.k, ev.secs,
           coalesce(ev.fac, p.facility_name) fac, coalesce(p.assigned_department, 'Not recorded') dept,
           coalesce(p.insurance_provider, 'Not recorded') payer
      FROM ev LEFT JOIN patients p ON p.mrn = ev.mrn WHERE coalesce(ev.fac, p.facility_name) IS NOT NULL),
  rows AS (
    SELECT h, fac, dept, payer,
           nullif(count(*) FILTER (WHERE t = 'med'), 0) med, nullif(count(*) FILTER (WHERE t = 'lab'), 0) lab,
           nullif(count(*) FILTER (WHERE t = 'rad'), 0) rad, nullif(count(*) FILTER (WHERE t = 'normal'), 0) normal,
           nullif(count(*) FILTER (WHERE t = 'low'), 0) low, nullif(count(*) FILTER (WHERE t = 'high'), 0) high,
           nullif(count(*) FILTER (WHERE t = 'critical'), 0) critical,
           nullif(count(*) FILTER (WHERE t = 'unflagged'), 0) unflagged
      FROM x GROUP BY 1,2,3,4),
  n AS (
    SELECT t, k, fac, count(*) FILTER (WHERE h < 6) n6, count(*) FILTER (WHERE h < 12) n12,
           count(*) FILTER (WHERE h < 24) n24
      FROM x WHERE k IS NOT NULL GROUP BY 1,2,3),
  scoped AS (
    SELECT t, k, fac, n6, n12, n24 FROM n
    UNION ALL
    SELECT t, k, NULL, sum(n6), sum(n12), sum(n24) FROM n GROUP BY 1,2),
  top AS (
    SELECT DISTINCT t, k FROM (
      SELECT t, k, row_number() OVER (PARTITION BY t, fac ORDER BY n6 DESC, k) r6,
             row_number() OVER (PARTITION BY t, fac ORDER BY n12 DESC, k) r12,
             row_number() OVER (PARTITION BY t, fac ORDER BY n24 DESC, k) r24 FROM scoped) r
     WHERE least(r6, r12, r24) <= 20),
  items AS (
    SELECT n.t, CASE WHEN top.k IS NULL THEN 'Other' ELSE n.k END k, n.fac,
           sum(n.n6) n6, sum(n.n12) n12, sum(n.n24) n24
      FROM n LEFT JOIN top ON top.t = n.t AND top.k = n.k GROUP BY 1,2,3)
  SELECT jsonb_build_object(
    'as_of', now(),
    'since', jsonb_build_object('lab', (SELECT min(created_at) FROM lab_orders)),
    'median_secs', (SELECT coalesce(jsonb_object_agg(t, s), '{}') FROM (
      SELECT t, round(percentile_cont(0.5) WITHIN GROUP (ORDER BY secs)::numeric, 1) s
        FROM x WHERE secs IS NOT NULL GROUP BY t) m),
    'rows', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(r))), '[]') FROM rows r),
    'items', (SELECT coalesce(jsonb_agg(to_jsonb(i)), '[]') FROM items i))
$$;

-- What the bills are made of and what came in. `charges` covers the same discharges as `billed` in nd_flow_cube, tax
-- included, so the two add up to the same total. `paid` goes by payment date; auto6, auto12 and auto24 are the
-- automatic payments among n6, n12 and n24.
CREATE OR REPLACE FUNCTION public.nd_revenue_cube(p_hours int DEFAULT 24)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH b AS (SELECT now() - make_interval(hours => least(greatest(coalesce(p_hours, 24), 1), 28)) f),
  inv AS (
    SELECT i.id, i.tax, p.facility_name fac, floor(extract(epoch FROM now() - p.discharge_time)/3600)::int h
      FROM b JOIN patients p ON p.discharge_time > b.f
      JOIN fhir_invoices i ON i.mrn = p.mrn AND i.discharged_at = p.discharge_time
     WHERE p.facility_name IS NOT NULL),
  line AS (
    SELECT inv.fac, inv.h, coalesce(c.category, 'other') k, c.amount amt
      FROM inv JOIN fhir_charge_items c ON c.invoice_id = inv.id
    UNION ALL SELECT fac, h, 'tax', tax FROM inv),
  pay AS (
    SELECT i.facility_name fac, floor(extract(epoch FROM now() - n.payment_date)/3600)::int h, n.amount amt,
           (n.payment_origin LIKE 'auto%') auto, extract(epoch FROM n.payment_date - i.issued_at)/3600 hrs
      FROM b, fhir_payment_notices n JOIN fhir_invoices i ON i.id = n.invoice_id
     WHERE n.payment_date > b.f AND i.facility_name IS NOT NULL)
  SELECT jsonb_build_object(
    'as_of', now(),
    'charges', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT fac, k, coalesce(sum(amt) FILTER (WHERE h < 6), 0) a6, coalesce(sum(amt) FILTER (WHERE h < 12), 0) a12,
             coalesce(sum(amt) FILTER (WHERE h < 24), 0) a24 FROM line GROUP BY 1,2) x),
    'paid', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT fac, count(*) FILTER (WHERE h < 6) n6, count(*) FILTER (WHERE h < 12) n12,
             count(*) FILTER (WHERE h < 24) n24, count(*) FILTER (WHERE h < 6 AND auto) auto6,
             count(*) FILTER (WHERE h < 12 AND auto) auto12, count(*) FILTER (WHERE h < 24 AND auto) auto24,
             coalesce(sum(amt) FILTER (WHERE h < 6), 0) a6, coalesce(sum(amt) FILTER (WHERE h < 12), 0) a12,
             coalesce(sum(amt) FILTER (WHERE h < 24), 0) a24 FROM pay GROUP BY 1) x),
    'median_hours_to_pay', (SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY hrs)::numeric, 1) FROM pay))
$$;

-- The value set library at work: every set with what binds, uses and reads it; the rules built on the sets and how
-- often each fired in 24 hours; the authoring pipeline; the audit. Network-wide: value sets are shared.
-- A consumer may call a set by its own name (value_set_dependencies.value_set_name), so names are resolved through
-- the bindings as well as the library.
-- A set counts as used by a use that names it anywhere: as its own set, or in its config (expected_set, drug_set, ...).
-- since is when the alerts and suggestions behind the 24-hour counts begin.
CREATE OR REPLACE FUNCTION public.nd_terminology()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH names AS (
    SELECT DISTINCT ON (nm) nm, id, live FROM (
      SELECT lower(btrim(name)) nm, id, status = 'published' live, 0 pref FROM custom_value_sets
      UNION ALL
      SELECT lower(btrim(d.value_set_name)), v.id, v.status = 'published', 1
        FROM value_set_dependencies d JOIN custom_value_sets v ON v.id = d.value_set_id) x
     ORDER BY nm, live DESC, pref, id),
  uses AS (
    SELECT u.id uid, u.use_type, u.value_set_name, u.config FROM value_set_uses u WHERE u.enabled),
  -- one row per rule a use configures, with every set the rule needs: it stays silent until all are published.
  -- A care gap use can carry more gaps in config.gaps. Uses that are not rules have no rule key.
  need AS (
    SELECT u.uid, u.use_type, CASE u.use_type WHEN 'care_gap' THEN 'care_gap' WHEN 'order_set_trigger' THEN 'order_set'
             WHEN 'order_set_suggestion' THEN 'order_set' ELSE 'alert' END t,
           coalesce(g->>'rule_key', g->>'gap_key', g->>'order_set_id') k,
           array_remove(ARRAY[u.value_set_name, g->>'a_set', g->>'b_set', g->>'drug_set', g->>'condition_set',
             g->>'expected_set'], NULL) sets
      FROM uses u CROSS JOIN LATERAL (
        SELECT u.config g UNION ALL
        SELECT jsonb_array_elements(CASE jsonb_typeof(u.config->'gaps') WHEN 'array' THEN u.config->'gaps' ELSE '[]' END)
      ) c),
  used AS (
    SELECT DISTINCT need.uid, need.use_type, n.id
      FROM need CROSS JOIN LATERAL unnest(need.sets) s JOIN names n ON n.nm = lower(btrim(s))),
  -- alerts name the sets they matched: "message · Value Sets: A, B [rule:code] (display)"
  cited AS (
    SELECT n.id, count(DISTINCT a.id) n
      FROM clinical_safety_alerts a
     CROSS JOIN LATERAL regexp_split_to_table(substring(a.family FROM 'Value Sets:\s*([^\[]+?)\s*\['), '\s*,\s*') s
      JOIN names n ON n.nm = lower(btrim(s))
     WHERE a.created_at > now() - interval '24 hours' GROUP BY 1),
  sets AS (
    SELECT v.name, v.status, v.vocabulary vocab, v.type, v.published_at::date published,
           jsonb_array_length(CASE jsonb_typeof(v.codes) WHEN 'array' THEN v.codes ELSE '[]' END) codes,
           (SELECT count(DISTINCT d.consumer) FROM value_set_dependencies d WHERE d.value_set_id = v.id) bound,
           (SELECT count(DISTINCT u.uid) FROM used u WHERE u.id = v.id) uses,
           (SELECT coalesce(jsonb_agg(DISTINCT u.use_type), '[]') FROM used u WHERE u.id = v.id) kinds,
           coalesce(r.n, 0) reads, r.last last_read, coalesce(r.by, '[]') readers, coalesce(c.n, 0) alerts
      FROM custom_value_sets v
      LEFT JOIN cited c ON c.id = v.id
      LEFT JOIN (SELECT value_set_id, sum(read_count) n, max(last_read_at) last,
                        jsonb_agg(consumer ORDER BY read_count DESC) by
                   FROM value_set_reads GROUP BY 1) r ON r.value_set_id = v.id),
  missing AS (
    SELECT DISTINCT need.uid, need.use_type, need.t, need.k, s name FROM need CROSS JOIN LATERAL unnest(need.sets) s
     WHERE NOT EXISTS (SELECT 1 FROM names n WHERE n.nm = lower(btrim(s)) AND n.live)),
  ready AS (
    SELECT t, k, bool_or(NOT EXISTS (SELECT 1 FROM missing m WHERE m.uid = need.uid AND m.k = need.k)) ok FROM need
     WHERE k IS NOT NULL AND use_type IN ('condition_alert', 'drug_pair_alert', 'drug_condition_alert', 'care_gap',
             'order_set_trigger', 'order_set_suggestion') GROUP BY 1,2),
  fired AS (
    SELECT 'alert' t, coalesce(rule_id, kind, 'Not recorded') k, count(*) n FROM clinical_safety_alerts
     WHERE created_at > now() - interval '24 hours' GROUP BY 1,2
    UNION ALL
    SELECT CASE WHEN suggestion_id LIKE 'care-gap:%' THEN 'care_gap' ELSE 'order_set' END,
           regexp_replace(suggestion_id, '^care-gap:', ''), count(*) FROM cds_suggestions
     WHERE created_at > now() - interval '24 hours' GROUP BY 1,2),
  waiting AS (
    SELECT m.name, count(DISTINCT m.uid) uses, jsonb_agg(DISTINCT m.use_type) kinds,
           (SELECT p.status FROM vsac_authoring_packets p
             WHERE lower(btrim(p.title)) IN (lower(m.name), lower(regexp_replace(m.name, '^SPEHR ', '')))
               AND p.status NOT IN ('withdrawn', 'rejected') ORDER BY p.updated_at DESC LIMIT 1) stage
      FROM missing m GROUP BY 1)
  SELECT jsonb_build_object(
    'as_of', now(),
    'since', jsonb_build_object('alert', (SELECT min(created_at) FROM clinical_safety_alerts),
      'cds', (SELECT min(created_at) FROM cds_suggestions)),
    'tracking_since', (SELECT min(first_read_at) FROM value_set_reads),
    'sets', (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.reads DESC, s.name), '[]') FROM sets s),
    'uses', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT use_type kind, count(*) n, count(*) FILTER (WHERE uid IN (SELECT uid FROM missing)) waiting
        FROM uses GROUP BY 1) x),
    'waiting', (SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.uses DESC, w.name), '[]') FROM waiting w),
    'rules', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT t, k, coalesce(f.n, 0) n, coalesce(r.ok, true) ready FROM ready r FULL JOIN fired f USING (t, k)) x),
    'packets', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT status, count(*) n FROM vsac_authoring_packets GROUP BY 1) x),
    'requests', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT status, count(*) n FROM terminology_requests GROUP BY 1) x),
    'requests_since', (SELECT min(requested_at) FROM terminology_requests),
    'findings', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT kind, status, count(*) n FROM value_set_audit_findings GROUP BY 1,2) x))
$$;

REVOKE ALL ON FUNCTION public.nd_now()             FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nd_orders_cube(int)  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nd_revenue_cube(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nd_terminology()     FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.nd_now(), public.nd_orders_cube(int), public.nd_revenue_cube(int),
  public.nd_terminology() TO anon, authenticated, service_role;
