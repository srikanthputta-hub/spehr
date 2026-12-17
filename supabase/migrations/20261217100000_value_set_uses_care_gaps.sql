-- value_set_uses: two new use kinds (docs/use-catalogue/wave2.md, step 3: care gaps and data-driven order sets).
--
--   use_type              consumer        config
--   care_gap              Care Gaps       gap_key (slug), message (<= 300), severity (INFO | MODERATE | HIGH),
--                                         condition_set, expected_set (set names, <= 300), lookback_days (int 1-3650),
--                                         rule_order (int), optional condition_scope (active | encounter)
--   order_set_suggestion  CDS Order Sets  order_set_id (slug, not a built-in id), label (<= 120),
--                                         severity (critical | red | amber), findings_only (bool),
--                                         items (1-12 of {kind lab|med|imaging|nursing, code (except nursing),
--                                         display (<= 120), optional dose / route / frequency / priority (<= 60)})
--
-- care_gap (src/lib/care-gaps.ts): a current diagnosis in condition_set with no order from expected_set (not cancelled
-- or rejected) in lookback_days raises one CDS suggestion per admission and a Preventive / Screening row on the chart.
-- The row belongs to one of the two sets it names (value_set_use_owner_valid), like a two-set drug rule.
-- order_set_suggestion (src/hooks/useCdsSuggestionsWatcher.ts, src/lib/cds-order-sets.ts): an order set defined as
-- data, triggered by the row's own set (and by any order_set_trigger row naming its id). The four built-in order sets
-- stay in code and cannot be redefined. The TypeScript side (supabase/functions/_shared/value-set-uses.ts) validates
-- the same rules.
--
-- Changes: the config validator gains both kinds; the owner check gains care_gap; the use_type CHECK is widened;
-- packet_link_use accepts both kinds. The bodies are the ones of 20261216140000_value_set_uses_order_panel.sql
-- (checked against the live definitions on 2026-12-17) with the new kinds added; every existing kind is unchanged.
-- No data is written (the seed rows are 20261217110000_wave2_care_gaps_seed.sql). Idempotent.

CREATE OR REPLACE FUNCTION public.value_set_use_config_valid(p_type text, c jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  slug  constant text := '^[a-z0-9][a-z0-9-]{0,63}$';
  code  constant text := '^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$';
BEGIN
  IF c IS NULL OR jsonb_typeof(c) <> 'object' THEN
    RETURN false;
  END IF;
  CASE p_type
    WHEN 'chart_chip' THEN
      RETURN public._vsu_text(c->'label', 12) AND public._vsu_text(c->'title', 120) AND public._vsu_int(c->'order');
    WHEN 'condition_alert' THEN
      RETURN jsonb_typeof(c->'rule_key') = 'string' AND (c->>'rule_key') ~ slug
         AND public._vsu_text(c->'message', 300)
         AND coalesce(c->>'severity', '') IN ('HIGH', 'CRITICAL') AND jsonb_typeof(c->'severity') = 'string'
         AND jsonb_typeof(c->'kind') = 'string' AND c->>'kind' = 'Clinical-Acuity'
         AND public._vsu_int(c->'rule_order') AND public._vsu_int(c->'set_order');
    WHEN 'order_set_trigger' THEN
      RETURN jsonb_typeof(c->'order_set_id') = 'string' AND (c->>'order_set_id') ~ slug
         AND jsonb_typeof(c->'findings_only') = 'boolean';
    WHEN 'cohort_tile' THEN
      RETURN jsonb_typeof(c->'tile_key') = 'string' AND (c->>'tile_key') ~ slug
         AND public._vsu_text(c->'label', 40) AND public._vsu_text(c->'subtitle', 120)
         AND jsonb_typeof(c->'description') = 'string' AND length(c->>'description') <= 400
         AND public._vsu_int(c->'order');
    WHEN 'coding_lookup' THEN
      RETURN jsonb_typeof(c->'keywords') = 'array'
         AND jsonb_array_length(c->'keywords') BETWEEN 1 AND 50
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c->'keywords') k WHERE NOT public._vsu_text(k, 80))
         AND jsonb_typeof(c->'target_code') = 'string' AND (c->>'target_code') ~ code
         AND public._vsu_int(c->'order');
    WHEN 'drug_pair_alert' THEN
      RETURN jsonb_typeof(c->'rule_key') = 'string' AND (c->>'rule_key') ~ slug
         AND public._vsu_text(c->'message', 300)
         AND coalesce(c->>'severity', '') IN ('HIGH', 'CRITICAL') AND jsonb_typeof(c->'severity') = 'string'
         AND jsonb_typeof(c->'kind') = 'string' AND c->>'kind' = 'Drug-Drug'
         AND public._vsu_text(c->'a_set', 300) AND public._vsu_text(c->'b_set', 300)
         AND public._vsu_int(c->'rule_order');
    WHEN 'drug_condition_alert' THEN
      RETURN jsonb_typeof(c->'rule_key') = 'string' AND (c->>'rule_key') ~ slug
         AND public._vsu_text(c->'message', 300)
         AND coalesce(c->>'severity', '') IN ('HIGH', 'CRITICAL') AND jsonb_typeof(c->'severity') = 'string'
         AND jsonb_typeof(c->'kind') = 'string' AND c->>'kind' = 'Clinical-Acuity'
         AND public._vsu_text(c->'drug_set', 300) AND public._vsu_text(c->'condition_set', 300)
         AND public._vsu_int(c->'rule_order');
    WHEN 'order_panel' THEN
      RETURN public._vsu_text(c->'label', 40)
         -- coalesce: a missing description must be false, not NULL (a CHECK passes on NULL)
         AND coalesce(jsonb_typeof(c->'description') = 'string' AND length(c->>'description') <= 200, false)
         AND public._vsu_text(c->'category', 40)
         AND public._vsu_int(c->'order')
         AND CASE WHEN public._vsu_int(c->'max_members')
                  THEN (c->>'max_members')::int BETWEEN 1 AND 100 ELSE false END;
    WHEN 'care_gap' THEN
      RETURN jsonb_typeof(c->'gap_key') = 'string' AND (c->>'gap_key') ~ slug
         AND public._vsu_text(c->'message', 300)
         AND coalesce(c->>'severity', '') IN ('INFO', 'MODERATE', 'HIGH') AND jsonb_typeof(c->'severity') = 'string'
         AND public._vsu_text(c->'condition_set', 300) AND public._vsu_text(c->'expected_set', 300)
         AND CASE WHEN public._vsu_int(c->'lookback_days')
                  THEN (c->>'lookback_days')::int BETWEEN 1 AND 3650 ELSE false END
         AND public._vsu_int(c->'rule_order')
         -- optional; coalesce: an absent scope must be true, not NULL
         AND coalesce(NOT (c ? 'condition_scope')
                      OR (jsonb_typeof(c->'condition_scope') = 'string'
                          AND c->>'condition_scope' IN ('active', 'encounter')), false);
    WHEN 'order_set_suggestion' THEN
      RETURN jsonb_typeof(c->'order_set_id') = 'string' AND (c->>'order_set_id') ~ slug
         -- the four built-in order sets (src/lib/cds-order-sets.ts) cannot be redefined as data
         AND c->>'order_set_id' NOT IN ('sepsis-bundle', 'acs', 'septic-shock', 'infection-workup')
         AND public._vsu_text(c->'label', 120)
         AND coalesce(c->>'severity', '') IN ('critical', 'red', 'amber') AND jsonb_typeof(c->'severity') = 'string'
         AND jsonb_typeof(c->'findings_only') = 'boolean'
         AND jsonb_typeof(c->'items') = 'array'
         AND jsonb_array_length(c->'items') BETWEEN 1 AND 12
         AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(c->'items') i
            WHERE NOT coalesce(
              jsonb_typeof(i) = 'object'
              AND jsonb_typeof(i->'kind') = 'string' AND i->>'kind' IN ('lab', 'med', 'imaging', 'nursing')
              AND public._vsu_text(i->'display', 120)
              AND CASE WHEN i->>'kind' = 'nursing' AND NOT (i ? 'code') THEN true
                       ELSE jsonb_typeof(i->'code') = 'string' AND (i->>'code') ~ code END
              AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['dose', 'route', 'frequency', 'priority']) f
                               WHERE i ? f AND NOT public._vsu_text(i->f, 60)),
              false));
    ELSE
      RETURN false;
  END CASE;
END;
$$;

CREATE OR REPLACE FUNCTION public.value_set_use_owner_valid(p_type text, p_name text, c jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE p_type
    WHEN 'drug_pair_alert' THEN btrim(p_name) IN (btrim(coalesce(c->>'a_set', '')), btrim(coalesce(c->>'b_set', '')))
    WHEN 'drug_condition_alert' THEN btrim(p_name) = btrim(coalesce(c->>'drug_set', ''))
    WHEN 'care_gap' THEN btrim(p_name) IN (btrim(coalesce(c->>'condition_set', '')), btrim(coalesce(c->>'expected_set', '')))
    ELSE true
  END;
$$;

ALTER TABLE public.value_set_uses DROP CONSTRAINT IF EXISTS value_set_uses_use_type_check;
ALTER TABLE public.value_set_uses ADD CONSTRAINT value_set_uses_use_type_check CHECK (use_type IN
  ('chart_chip', 'condition_alert', 'order_set_trigger', 'cohort_tile', 'coding_lookup',
   'drug_pair_alert', 'drug_condition_alert', 'order_panel', 'care_gap', 'order_set_suggestion'));

COMMENT ON TABLE public.value_set_uses IS
  'Behaviour of a bound value set per consumer (chart chip, condition alert, order-set trigger, cohort tile, coding lookup, drug pair alert, drug-condition alert, lab order panel, care gap, order-set suggestion). See supabase/functions/_shared/value-set-uses.ts.';

CREATE OR REPLACE FUNCTION public.packet_link_use(p_packet_id uuid, p_use jsonb, p_actor text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v        public.vsac_authoring_packets;
  actor    text := public._packet_actor(p_actor);
  t        text;
  cons     text;
  nm       text;
  cfg      jsonb;
  lib_name text;
  use_name text;
  dep      uuid;
BEGIN
  IF p_use IS NULL OR jsonb_typeof(p_use) <> 'object' THEN
    RAISE EXCEPTION 'use must be an object {use_type, consumer, value_set_name, config}';
  END IF;
  t    := p_use->>'use_type';
  cons := btrim(coalesce(p_use->>'consumer', ''));
  nm   := btrim(coalesce(p_use->>'value_set_name', ''));
  cfg  := p_use->'config';
  IF t IS NULL OR t NOT IN ('chart_chip', 'condition_alert', 'order_set_trigger', 'cohort_tile', 'coding_lookup',
                           'drug_pair_alert', 'drug_condition_alert', 'order_panel', 'care_gap',
                           'order_set_suggestion') THEN
    RAISE EXCEPTION 'unknown use_type %', coalesce(t, '(none)');
  END IF;
  IF cons = '' OR length(cons) > 200 THEN RAISE EXCEPTION 'use consumer is required (max 200 characters)'; END IF;
  IF nm = '' OR length(nm) > 300 THEN RAISE EXCEPTION 'use value_set_name is required (max 300 characters)'; END IF;
  IF NOT public.value_set_use_config_valid(t, cfg) THEN
    RAISE EXCEPTION 'use config is not valid for %', t;
  END IF;
  IF NOT public.value_set_use_owner_valid(t, nm, cfg) THEN
    RAISE EXCEPTION 'a % use belongs to a drug set it names (value_set_name %)', t, nm;
  END IF;

  v := public._packet_lock(p_packet_id);
  IF v.status <> 'imported' THEN
    RAISE EXCEPTION 'packet % is %: a use can only be wired while imported', v.slug, v.status;
  END IF;
  IF v.custom_value_set_id IS NULL THEN
    RAISE EXCEPTION 'packet % has no imported value set yet: link the import first (packet_link_import)', v.slug;
  END IF;
  SELECT name INTO lib_name FROM public.custom_value_sets
   WHERE id = v.custom_value_set_id AND status = 'published';
  IF lib_name IS NULL THEN
    RAISE EXCEPTION 'publish the imported value set in the library before wiring its use';
  END IF;

  SELECT d.id INTO dep FROM public.value_set_dependencies d
   WHERE d.consumer = cons AND d.value_set_name = nm
   ORDER BY (d.value_set_id = v.custom_value_set_id) DESC NULLS LAST, d.created_at
   LIMIT 1;
  IF dep IS NULL THEN
    INSERT INTO public.value_set_dependencies
      (consumer, value_set_name, value_set_id, lookup_mode, required, purpose, notes, created_by_type)
    VALUES (cons, nm, NULL, 'by_name', false, 'Wired on import (' || t || ')',
            'Created by Finish in SPEHR for packet ' || v.slug, 'system')
    RETURNING id INTO dep;
  END IF;

  -- A cohort tile reads its set by library name; every other use by the dependency name.
  use_name := CASE WHEN t = 'cohort_tile' THEN lib_name ELSE nm END;
  INSERT INTO public.value_set_uses (consumer, value_set_name, use_type, config, enabled, source_packet_id, notes)
  VALUES (cons, use_name, t, cfg, true, v.id, 'Wired on import by ' || actor)
  ON CONFLICT (consumer, value_set_name, use_type) DO UPDATE
     SET config = EXCLUDED.config, enabled = true, source_packet_id = EXCLUDED.source_packet_id,
         notes = EXCLUDED.notes, updated_at = now();

  PERFORM public._packet_audit(v, 'binding_linked', actor, 'use wired: ' || t || ' for ' || cons,
    jsonb_build_object('use', p_use, 'dependency_id', dep, 'value_set_uses_name', use_name));
  RETURN dep;
END;
$$;

REVOKE ALL ON FUNCTION public.packet_link_use(uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.packet_link_use(uuid, jsonb, text) TO anon, authenticated, service_role;
