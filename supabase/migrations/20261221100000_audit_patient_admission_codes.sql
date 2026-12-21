-- Usage audit: count the admission codes held on patients.snomed_codes as live matches.
--
-- refresh_value_set_audit() looked for a set's codes in conditions, orders, procedures, labs and allergies, but the
-- acute-pathway codes (ACS, pneumonia, febrile neutropenia, PE...) live on patients.snomed_codes, so a set matching
-- only those (SPEHR Community Acquired Pneumonia: 32 patients, 0 condition rows) was flagged "bound, but matches no
-- live record". Everything else in the function is unchanged; one source is added to _vsa_matches.

CREATE OR REPLACE FUNCTION public.refresh_value_set_audit()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  n_unbound int := 0;
  n_inert int := 0;
  n_subset int := 0;
  n_resolved int := 0;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _vsa_codes (set_id uuid, code text) ON COMMIT DROP;
  TRUNCATE _vsa_codes;
  INSERT INTO _vsa_codes
  SELECT DISTINCT v.id, btrim(c->>'code')
    FROM public.custom_value_sets v, jsonb_array_elements(coalesce(v.codes, '[]'::jsonb)) c
   WHERE v.status = 'published' AND btrim(coalesce(c->>'code', '')) <> '';
  CREATE INDEX ON _vsa_codes (code);

  CREATE TEMP TABLE IF NOT EXISTS _vsa_matches (set_id uuid, source text, n bigint) ON COMMIT DROP;
  TRUNCATE _vsa_matches;
  INSERT INTO _vsa_matches
  SELECT k.set_id, 'conditions', count(*) FROM public.conditions c JOIN _vsa_codes k ON k.code IN (c.snomed_code, c.icd10_code) GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'patient admission codes', count(*)
    FROM (SELECT btrim(unnest(p.snomed_codes)) AS code FROM public.patients p WHERE p.snomed_codes IS NOT NULL) pc
    JOIN _vsa_codes k ON k.code = pc.code GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'medication orders', count(*) FROM public.medication_orders m JOIN _vsa_codes k ON k.code = m.rxnorm_code GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'procedures', count(*) FROM public.procedures p JOIN _vsa_codes k ON k.code IN (p.cpt_code, p.snomed_code) GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'radiology orders', count(*) FROM public.radiology_orders r JOIN _vsa_codes k ON k.code = r.snomed_code GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'lab orders', count(*) FROM public.lab_orders l JOIN _vsa_codes k ON k.code = l.loinc_code GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'allergies', count(*) FROM public.allergies a JOIN _vsa_codes k ON k.code = a.substance_snomed GROUP BY k.set_id;

  CREATE TEMP TABLE IF NOT EXISTS _vsa_seen (fingerprint text) ON COMMIT DROP;
  TRUNCATE _vsa_seen;

  WITH tot AS (
    SELECT set_id, sum(n) total, jsonb_object_agg(source, n) ev FROM _vsa_matches GROUP BY set_id
  ), ins AS (
    INSERT INTO public.value_set_audit_findings
      (fingerprint, kind, value_set_id, value_set_name, headline, detail, suggested_action, evidence, priority)
    SELECT 'unbound_matches_data|' || v.id, 'unbound_matches_data', v.id, v.name,
           v.name || ' matches ' || t.total || ' live records, but nothing uses it',
           'No part of the system is bound to this set, yet its codes appear in the data the app holds.',
           'Bind a consumer: a chart chip, an alert rule, an order-set trigger or a cohort.',
           t.ev, 40
      FROM public.custom_value_sets v JOIN tot t ON t.set_id = v.id
     WHERE v.status = 'published' AND t.total >= 5
       AND NOT EXISTS (SELECT 1 FROM public.value_set_dependencies d WHERE d.value_set_id = v.id)
    ON CONFLICT (fingerprint) DO UPDATE
      SET headline = EXCLUDED.headline, evidence = EXCLUDED.evidence, last_seen_at = now(),
          status = CASE WHEN value_set_audit_findings.status = 'resolved' THEN 'open' ELSE value_set_audit_findings.status END,
          resolved_at = CASE WHEN value_set_audit_findings.status = 'resolved' THEN NULL ELSE value_set_audit_findings.resolved_at END
    RETURNING fingerprint
  ) INSERT INTO _vsa_seen SELECT fingerprint FROM ins;
  GET DIAGNOSTICS n_unbound = ROW_COUNT;

  WITH ins AS (
    INSERT INTO public.value_set_audit_findings
      (fingerprint, kind, value_set_id, value_set_name, headline, detail, suggested_action, evidence, priority)
    SELECT 'inert_binding|' || v.id, 'inert_binding', v.id, v.name,
           v.name || ' is bound, but matches no live record',
           'Bound to ' || (SELECT string_agg(DISTINCT d.consumer, ', ') FROM public.value_set_dependencies d WHERE d.value_set_id = v.id)
             || '. None of its codes appear in conditions, patient admission codes, orders, procedures, labs or allergies, so the consumer can never fire on today''s data.',
           'Check the consumer is looking for the right vocabulary or code, or retire the set.',
           '{}'::jsonb, 30
      FROM public.custom_value_sets v
     WHERE v.status = 'published'
       AND EXISTS (SELECT 1 FROM public.value_set_dependencies d WHERE d.value_set_id = v.id)
       AND NOT EXISTS (SELECT 1 FROM _vsa_matches m WHERE m.set_id = v.id)
    ON CONFLICT (fingerprint) DO UPDATE
      SET last_seen_at = now(),
          status = CASE WHEN value_set_audit_findings.status = 'resolved' THEN 'open' ELSE value_set_audit_findings.status END,
          resolved_at = CASE WHEN value_set_audit_findings.status = 'resolved' THEN NULL ELSE value_set_audit_findings.resolved_at END
    RETURNING fingerprint
  ) INSERT INTO _vsa_seen SELECT fingerprint FROM ins;
  GET DIAGNOSTICS n_inert = ROW_COUNT;

  WITH sizes AS (SELECT set_id, count(*) n FROM _vsa_codes GROUP BY set_id),
  pairs AS (
    SELECT a.set_id a_id, b.set_id b_id, count(*) shared
      FROM _vsa_codes a JOIN _vsa_codes b ON a.code = b.code AND a.set_id <> b.set_id
     GROUP BY a.set_id, b.set_id
  ), contained AS (
    SELECT p.a_id, p.b_id FROM pairs p
      JOIN sizes sa ON sa.set_id = p.a_id JOIN sizes sb ON sb.set_id = p.b_id
     WHERE p.shared = sa.n AND sa.n < sb.n
  ), ins AS (
    INSERT INTO public.value_set_audit_findings
      (fingerprint, kind, value_set_id, value_set_name, headline, detail, suggested_action, evidence, priority)
    SELECT 'subset_duplicate|' || a.id || '|' || b.id, 'subset_duplicate', a.id, a.name,
           a.name || ' is fully contained in ' || b.name,
           'Every code in ' || a.name || ' is also in ' || b.name || ', which finds more records.',
           'Retire ' || a.name || ', or keep it only if it carries a distinct meaning.',
           jsonb_build_object('contained_in', b.name), 35
      FROM contained c
      JOIN public.custom_value_sets a ON a.id = c.a_id
      JOIN public.custom_value_sets b ON b.id = c.b_id
    ON CONFLICT (fingerprint) DO UPDATE
      SET last_seen_at = now(),
          status = CASE WHEN value_set_audit_findings.status = 'resolved' THEN 'open' ELSE value_set_audit_findings.status END,
          resolved_at = CASE WHEN value_set_audit_findings.status = 'resolved' THEN NULL ELSE value_set_audit_findings.resolved_at END
    RETURNING fingerprint
  ) INSERT INTO _vsa_seen SELECT fingerprint FROM ins;
  GET DIAGNOSTICS n_subset = ROW_COUNT;

  UPDATE public.value_set_audit_findings f
     SET status = 'resolved', resolved_at = now()
   WHERE f.status = 'open'
     AND f.kind IN ('unbound_matches_data', 'inert_binding', 'subset_duplicate')
     AND NOT EXISTS (SELECT 1 FROM _vsa_seen s WHERE s.fingerprint = f.fingerprint);
  GET DIAGNOSTICS n_resolved = ROW_COUNT;

  RETURN jsonb_build_object('unbound_matches_data', n_unbound, 'inert_binding', n_inert,
                            'subset_duplicate', n_subset, 'resolved', n_resolved);
END;
$function$;
