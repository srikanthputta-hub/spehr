-- value_set_uses: four operations use kinds (docs/use-catalogue/wave3.md on claude/wave3-catalogue, step 2: the
-- PROPOSED kinds, structural gaps 5 and 7).
--
--   use_type               consumer                   config
--   follow_up_rule         Discharge Follow-Up        rule_key (slug), label (<= 120), specialty (<= 60),
--                                                     within_days (int 1-90), severity (INFO | MODERATE | HIGH)
--   discharge_instruction  Discharge Instructions     instruction_key (slug), title (<= 80), text (<= 600),
--                                                     audience (patient | caregiver | patient_and_caregiver),
--                                                     optional order (int)
--   nursing_task           Nursing Board Tasks        task_key (slug), label (<= 40), due_hint (<= 60),
--                                                     optional order (int)
--   board_alert            Nursing Board Alert Pill   pill_key (slug), label (<= 40), severity (critical | warning),
--                                                     optional order (int)
--
-- Readers (supabase/functions/_shared/operations-uses.ts): ghost-discharge-worker books the recall visit with a
-- matching rule's specialty within its window (no recall_rate coin flip; the shortest matching window wins; without
-- a rule the coin flip and the PCP at 7 days are unchanged), and the discharge summary says so and appends the
-- instruction blocks to Patient Education & Counseling; the nursing board fills its Tasks column and shows the coded
-- pill (the chief-complaint keyword pill stays the fallback). Each row matches on its own set (no owner rule: the
-- owner check's ELSE true covers the new kinds, so value_set_use_owner_valid is not redefined).
--
-- Changes: the config validator gains the four kinds; the use_type CHECK is widened; packet_link_use accepts them.
-- The bodies are those of 20261218100000_value_set_uses_care_gap_gaps.sql (validator) and
-- 20261217100000_value_set_uses_care_gaps.sql (packet_link_use), both checked against the live definitions on
-- 2026-12-18 (same code, comments aside), with only the new kinds added; every existing kind is unchanged. The unique
-- key and every existing row stay as they are. The TypeScript side (supabase/functions/_shared/value-set-uses.ts)
-- validates the same rules. No data is written (the seed rows are 20261218150000_wave3_operations_uses_seed.sql).
-- Idempotent.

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
      -- the row's own gap, then the optional extra gaps: 1-10 objects, each a single gap (no nested gaps), and every
      -- gap_key in the row distinct. coalesce: NULL must be false (a CHECK passes on NULL).
      -- (CASE, not AND: the array functions must not see a scalar)
      RETURN public._vsu_care_gap_entry_valid(c)
         AND coalesce(
               CASE WHEN NOT (c ? 'gaps') THEN true
                    WHEN jsonb_typeof(c->'gaps') <> 'array' THEN false
                    WHEN jsonb_array_length(c->'gaps') NOT BETWEEN 1 AND 10 THEN false
                    ELSE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c->'gaps') g
                                      WHERE NOT (public._vsu_care_gap_entry_valid(g) AND NOT (g ? 'gaps')))
                         AND (SELECT count(*) = count(DISTINCT k)
                                FROM (SELECT c->>'gap_key' AS k
                                      UNION ALL
                                      SELECT g->>'gap_key' FROM jsonb_array_elements(c->'gaps') g) keys)
               END,
               false);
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
    WHEN 'follow_up_rule' THEN
      RETURN jsonb_typeof(c->'rule_key') = 'string' AND (c->>'rule_key') ~ slug
         AND public._vsu_text(c->'label', 120)
         AND public._vsu_text(c->'specialty', 60)
         AND CASE WHEN public._vsu_int(c->'within_days')
                  THEN (c->>'within_days')::int BETWEEN 1 AND 90 ELSE false END
         AND coalesce(c->>'severity', '') IN ('INFO', 'MODERATE', 'HIGH') AND jsonb_typeof(c->'severity') = 'string';
    WHEN 'discharge_instruction' THEN
      RETURN jsonb_typeof(c->'instruction_key') = 'string' AND (c->>'instruction_key') ~ slug
         AND public._vsu_text(c->'title', 80)
         AND public._vsu_text(c->'text', 600)
         AND coalesce(c->>'audience', '') IN ('patient', 'caregiver', 'patient_and_caregiver')
         AND jsonb_typeof(c->'audience') = 'string'
         -- optional; an absent order is true (coalesce: NULL must be false, a CHECK passes on NULL)
         AND coalesce(NOT (c ? 'order') OR public._vsu_int(c->'order'), false);
    WHEN 'nursing_task' THEN
      RETURN jsonb_typeof(c->'task_key') = 'string' AND (c->>'task_key') ~ slug
         AND public._vsu_text(c->'label', 40)
         AND public._vsu_text(c->'due_hint', 60)
         AND coalesce(NOT (c ? 'order') OR public._vsu_int(c->'order'), false);
    WHEN 'board_alert' THEN
      RETURN jsonb_typeof(c->'pill_key') = 'string' AND (c->>'pill_key') ~ slug
         AND public._vsu_text(c->'label', 40)
         AND coalesce(c->>'severity', '') IN ('critical', 'warning') AND jsonb_typeof(c->'severity') = 'string'
         AND coalesce(NOT (c ? 'order') OR public._vsu_int(c->'order'), false);
    ELSE
      RETURN false;
  END CASE;
END;
$$;

ALTER TABLE public.value_set_uses DROP CONSTRAINT IF EXISTS value_set_uses_use_type_check;
ALTER TABLE public.value_set_uses ADD CONSTRAINT value_set_uses_use_type_check CHECK (use_type IN
  ('chart_chip', 'condition_alert', 'order_set_trigger', 'cohort_tile', 'coding_lookup',
   'drug_pair_alert', 'drug_condition_alert', 'order_panel', 'care_gap', 'order_set_suggestion',
   'follow_up_rule', 'discharge_instruction', 'nursing_task', 'board_alert'));

COMMENT ON TABLE public.value_set_uses IS
  'Behaviour of a bound value set per consumer (chart chip, condition alert, order-set trigger, cohort tile, coding lookup, drug pair alert, drug-condition alert, lab order panel, care gap, order-set suggestion, discharge follow-up rule, discharge instruction, nursing board task, nursing board alert pill). See supabase/functions/_shared/value-set-uses.ts.';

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
                           'order_set_suggestion', 'follow_up_rule', 'discharge_instruction', 'nursing_task',
                           'board_alert') THEN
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
