-- value_set_uses: two new use kinds for the Safety Alerts Engine (docs/use-catalogue/wave1.md, second half).
--
--   use_type              consumer               config
--   drug_pair_alert       Safety Alerts Engine   rule_key, message, severity (HIGH|CRITICAL), kind ("Drug-Drug"),
--                                                a_set, b_set (drug set names; equal = two different drugs of one set),
--                                                rule_order
--   drug_condition_alert  Safety Alerts Engine   rule_key, message, severity (HIGH|CRITICAL), kind ("Clinical-Acuity"),
--                                                drug_set, condition_set, rule_order
--
-- A two-set rule is carried by the uses row of each DRUG set it names (value_set_name = a_set or b_set, or = drug_set):
-- "Finish in SPEHR" (packet_link_use) writes it when that set is imported, and the engine fires the rule only once
-- every set it names is published. The TypeScript side (supabase/functions/_shared/value-set-uses.ts) validates the
-- same rules and has no built-in defaults for these kinds, so nothing changes until a row exists.
--
-- Changes: the config validator gains the two kinds; the use_type CHECK is widened; a new CHECK ties a two-set row to
-- one of its drug sets; packet_link_use accepts the two kinds. No data is written. Idempotent.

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
    ELSE true
  END;
$$;

ALTER TABLE public.value_set_uses DROP CONSTRAINT IF EXISTS value_set_uses_use_type_check;
ALTER TABLE public.value_set_uses ADD CONSTRAINT value_set_uses_use_type_check CHECK (use_type IN
  ('chart_chip', 'condition_alert', 'order_set_trigger', 'cohort_tile', 'coding_lookup',
   'drug_pair_alert', 'drug_condition_alert'));

ALTER TABLE public.value_set_uses DROP CONSTRAINT IF EXISTS value_set_uses_owner_chk;
ALTER TABLE public.value_set_uses ADD CONSTRAINT value_set_uses_owner_chk
  CHECK (public.value_set_use_owner_valid(use_type, value_set_name, config));

COMMENT ON TABLE public.value_set_uses IS
  'Behaviour of a bound value set per consumer (chart chip, condition alert, order-set trigger, cohort tile, coding lookup, drug pair alert, drug-condition alert). See supabase/functions/_shared/value-set-uses.ts.';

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
                           'drug_pair_alert', 'drug_condition_alert') THEN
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
