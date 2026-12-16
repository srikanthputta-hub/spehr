-- value_set_uses: a new use kind for the physician order-panel picker (docs/use-catalogue/wave2.md, step 2).
--
--   use_type     consumer                 config
--   order_panel  Physician Order Panels   label (<= 40), description (<= 200, may be ""), category (<= 40, e.g.
--                                         "Chemistry", "Hematology", "Cardiac"), order (int), max_members (int 1-100)
--
-- The picker (src/components/physician/OrderPanelPicker.tsx, src/lib/order-panels.ts) lists the published LOINC sets
-- with an enabled order_panel row (label, category, order and member cap from the row) and, as before, every other
-- published LOINC/Mixed set that has no row. "Finish in SPEHR" (packet_link_use) writes the row when a catalogue panel
-- is imported. The TypeScript side (supabase/functions/_shared/value-set-uses.ts) validates the same rules.
--
-- Changes: the config validator gains the kind; the use_type CHECK is widened; packet_link_use accepts the kind. The
-- bodies are the ones of 20261216100000_value_set_uses_drug_rules.sql (checked against the live definitions on
-- 2026-12-16) with order_panel added; every existing kind and the owner check are unchanged (an order_panel row is
-- owned by its own set, so value_set_use_owner_valid needs no change). No data is written. Idempotent.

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
    ELSE
      RETURN false;
  END CASE;
END;
$$;

ALTER TABLE public.value_set_uses DROP CONSTRAINT IF EXISTS value_set_uses_use_type_check;
ALTER TABLE public.value_set_uses ADD CONSTRAINT value_set_uses_use_type_check CHECK (use_type IN
  ('chart_chip', 'condition_alert', 'order_set_trigger', 'cohort_tile', 'coding_lookup',
   'drug_pair_alert', 'drug_condition_alert', 'order_panel'));

COMMENT ON TABLE public.value_set_uses IS
  'Behaviour of a bound value set per consumer (chart chip, condition alert, order-set trigger, cohort tile, coding lookup, drug pair alert, drug-condition alert, lab order panel). See supabase/functions/_shared/value-set-uses.ts.';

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
                           'drug_pair_alert', 'drug_condition_alert', 'order_panel') THEN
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
