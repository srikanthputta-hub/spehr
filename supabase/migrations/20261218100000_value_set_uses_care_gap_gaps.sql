-- value_set_uses: one care_gap row may carry several gaps (docs/use-catalogue/wave3.md, structural gap 1).
--
-- value_set_uses is UNIQUE (consumer, value_set_name, use_type) and a care_gap row belongs to its condition set or its
-- expected set, so a set could carry only one gap. Discharge planning needs several per set (heart failure: ACE
-- inhibitor/ARB, beta blocker, MRA; ACS: statin, antiplatelet, P2Y12 inhibitor, beta blocker; stroke: statin,
-- antithrombotic). The least invasive fix keeps the key and lets one row carry extra gaps:
--
--   care_gap config   unchanged single-gap fields (gap_key, message, severity, condition_set, expected_set,
--                     lookback_days, rule_order, optional condition_scope), plus an OPTIONAL `gaps`: 1-10 more gaps,
--                     each an object with exactly those single-gap fields (no nested `gaps`). Every gap_key in the
--                     row (the top-level one and each in `gaps`) is distinct; each one is its own suggestion
--                     (care-gap:<gap_key>). The owner check applies to every gap: each names the row's set as its
--                     condition_set or expected_set.
--
-- Why not widen the key with gap_key: packet_link_use's ON CONFLICT (consumer, value_set_name, use_type), the seed
-- migrations' ON CONFLICT clauses and the TypeScript usesKey would all have to change to an expression index. Here
-- nothing else moves: the unique key, packet_link_use (it calls both functions below), the use_type CHECK and every
-- existing row (none has `gaps`) stay exactly as they are.
--
-- Changes: a helper `_vsu_care_gap_entry_valid` (the single-gap check, moved out of the validator unchanged); the
-- validator's care_gap branch calls it and checks `gaps`; the owner check's care_gap branch also checks `gaps`. The
-- bodies are those of 20261217100000_value_set_uses_care_gaps.sql (checked against the live definitions on
-- 2026-12-18: same code, comments aside) with only those two branches changed; every other kind is unchanged. The
-- TypeScript side (supabase/functions/_shared/value-set-uses.ts) validates the same rules. No data is written.
-- Idempotent.

CREATE OR REPLACE FUNCTION public._vsu_care_gap_entry_valid(c jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT coalesce(
    jsonb_typeof(c) = 'object'
    AND jsonb_typeof(c->'gap_key') = 'string' AND (c->>'gap_key') ~ '^[a-z0-9][a-z0-9-]{0,63}$'
    AND public._vsu_text(c->'message', 300)
    AND coalesce(c->>'severity', '') IN ('INFO', 'MODERATE', 'HIGH') AND jsonb_typeof(c->'severity') = 'string'
    AND public._vsu_text(c->'condition_set', 300) AND public._vsu_text(c->'expected_set', 300)
    AND CASE WHEN public._vsu_int(c->'lookback_days')
             THEN (c->>'lookback_days')::int BETWEEN 1 AND 3650 ELSE false END
    AND public._vsu_int(c->'rule_order')
    -- optional; an absent scope is true
    AND (NOT (c ? 'condition_scope')
         OR (jsonb_typeof(c->'condition_scope') = 'string'
             AND c->>'condition_scope' IN ('active', 'encounter'))),
    false);
$$;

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
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c->'gaps') = 'array' THEN c->'gaps' ELSE '[]'::jsonb END) g
         WHERE btrim(p_name) NOT IN (btrim(coalesce(g->>'condition_set', '')), btrim(coalesce(g->>'expected_set', ''))))
    ELSE true
  END;
$$;
