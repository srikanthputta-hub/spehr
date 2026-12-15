-- value_set_uses: what a bound value set DOES for its consumer, held as data instead of TypeScript.
--
-- A value_set_dependencies row says "consumer X reads set Y". A value_set_uses row says what X does with it:
--
--   use_type           consumer that reads it            config
--   chart_chip         Patient Condition Flags           label (<=12), title, order
--   condition_alert    Safety Alerts Engine              rule_key, message, severity (HIGH|CRITICAL),
--                                                        kind ("Clinical-Acuity"), rule_order, set_order
--   order_set_trigger  CDS Order Sets / Safety Alerts    order_set_id (acs | infection-workup | sepsis-bundle |
--                      Engine (codes read as bound to    septic-shock), findings_only
--                      that consumer)
--   cohort_tile        Cohort Counts Strip               tile_key, label, subtitle, description, order
--                      (set read by its library name)
--   coding_lookup      Admission Diagnosis Coding        keywords[], target_code, order
--
-- The TypeScript side (supabase/functions/_shared/value-set-uses.ts) validates every row again and falls back to the
-- built-in defaults when this table is missing, empty for a consumer, or a row is invalid. The seed below reproduces
-- those built-in defaults exactly (a parity test reads this file and compares).
--
-- Writes go through packet_link_use (SECURITY DEFINER, called by "Finish in SPEHR"), so the browser gets SELECT only.

CREATE OR REPLACE FUNCTION public._vsu_text(v jsonb, max_len int)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN jsonb_typeof(v) = 'string'
              THEN btrim(v #>> '{}') <> '' AND length(v #>> '{}') <= max_len ELSE false END;
$$;

CREATE OR REPLACE FUNCTION public._vsu_int(v jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN jsonb_typeof(v) = 'number' AND (v #>> '{}') ~ '^[0-9]{1,5}$'
              THEN (v #>> '{}')::int <= 10000 ELSE false END;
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
    ELSE
      RETURN false;
  END CASE;
END;
$$;

CREATE TABLE IF NOT EXISTS public.value_set_uses (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consumer         text NOT NULL CHECK (btrim(consumer) <> '' AND length(consumer) <= 200),
  value_set_name   text NOT NULL CHECK (btrim(value_set_name) <> '' AND length(value_set_name) <= 300),
  use_type         text NOT NULL CHECK (use_type IN
                     ('chart_chip', 'condition_alert', 'order_set_trigger', 'cohort_tile', 'coding_lookup')),
  config           jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled          boolean NOT NULL DEFAULT true,
  notes            text,
  source_packet_id uuid REFERENCES public.vsac_authoring_packets(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT value_set_uses_key UNIQUE (consumer, value_set_name, use_type),
  CONSTRAINT value_set_uses_config_chk CHECK (public.value_set_use_config_valid(use_type, config))
);

COMMENT ON TABLE public.value_set_uses IS
  'Behaviour of a bound value set per consumer (chart chip, condition alert, order-set trigger, cohort tile, coding lookup). See supabase/functions/_shared/value-set-uses.ts.';

DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.value_set_uses;
CREATE TRIGGER trg_touch_updated_at BEFORE UPDATE ON public.value_set_uses
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

ALTER TABLE public.value_set_uses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vsu_anon_select ON public.value_set_uses;
CREATE POLICY vsu_anon_select ON public.value_set_uses FOR SELECT TO anon, authenticated USING (true);
GRANT SELECT ON public.value_set_uses TO anon, authenticated;

-- Seed: today's hardcoded behaviour, row for row. ON CONFLICT DO NOTHING so a re-run never overwrites a tuned row.
INSERT INTO public.value_set_uses (consumer, value_set_name, use_type, config, enabled, notes)
SELECT r->>'consumer', r->>'value_set_name', r->>'use_type', r->'config', (r->>'enabled')::boolean,
       'Seeded from the built-in defaults (behaviour-preserving)'
  FROM jsonb_array_elements($seed$
[
  {"consumer": "Patient Condition Flags", "value_set_name": "Hypertension", "use_type": "chart_chip", "enabled": true, "config": {"label": "HTN", "title": "Hypertension", "order": 10}},
  {"consumer": "Patient Condition Flags", "value_set_name": "Type 2 diabetes mellitus", "use_type": "chart_chip", "enabled": true, "config": {"label": "T2DM", "title": "Type 2 diabetes mellitus", "order": 20}},
  {"consumer": "Patient Condition Flags", "value_set_name": "COPD", "use_type": "chart_chip", "enabled": true, "config": {"label": "COPD", "title": "Chronic obstructive pulmonary disease", "order": 30}},
  {"consumer": "Patient Condition Flags", "value_set_name": "Coronary arteriosclerosis", "use_type": "chart_chip", "enabled": true, "config": {"label": "CAD", "title": "Coronary artery disease", "order": 40}},
  {"consumer": "Patient Condition Flags", "value_set_name": "Atrial Fibrillation", "use_type": "chart_chip", "enabled": true, "config": {"label": "AF", "title": "Atrial fibrillation", "order": 50}},
  {"consumer": "Patient Condition Flags", "value_set_name": "Gastroesophageal reflux disease and descendants", "use_type": "chart_chip", "enabled": true, "config": {"label": "GERD", "title": "Gastroesophageal reflux disease", "order": 60}},
  {"consumer": "Patient Condition Flags", "value_set_name": "SPEHR Hyperlipidemia", "use_type": "chart_chip", "enabled": true, "config": {"label": "HLD", "title": "Hyperlipidemia", "order": 70}},
  {"consumer": "Patient Condition Flags", "value_set_name": "SPEHR Ischemic Stroke", "use_type": "chart_chip", "enabled": true, "config": {"label": "Stroke", "title": "Ischemic stroke", "order": 80}},

  {"consumer": "Safety Alerts Engine", "value_set_name": "High-Acuity ED Presentations", "use_type": "condition_alert", "enabled": true, "config": {"rule_key": "rule3-high-acuity", "message": "🔴 High-Acuity Presentation — immediate physician review required", "rule_order": 3, "set_order": 1, "severity": "CRITICAL", "kind": "Clinical-Acuity"}},
  {"consumer": "Safety Alerts Engine", "value_set_name": "Sepsis Indicators", "use_type": "condition_alert", "enabled": true, "config": {"rule_key": "rule4-sepsis", "message": "🔴 Sepsis Indicator — initiate 3-hour bundle protocol", "rule_order": 4, "set_order": 1, "severity": "CRITICAL", "kind": "Clinical-Acuity"}},
  {"consumer": "Safety Alerts Engine", "value_set_name": "Slurred speech", "use_type": "condition_alert", "enabled": true, "config": {"rule_key": "rule5-stroke-signs", "message": "🔴 Stroke Warning Sign — immediate neurological assessment, activate the stroke pathway", "rule_order": 5, "set_order": 1, "severity": "CRITICAL", "kind": "Clinical-Acuity"}},
  {"consumer": "Safety Alerts Engine", "value_set_name": "Weakness of face muscles", "use_type": "condition_alert", "enabled": true, "config": {"rule_key": "rule5-stroke-signs", "message": "🔴 Stroke Warning Sign — immediate neurological assessment, activate the stroke pathway", "rule_order": 5, "set_order": 2, "severity": "CRITICAL", "kind": "Clinical-Acuity"}},

  {"consumer": "CDS Order Sets", "value_set_name": "Acute Coronary Syndrome Presentations", "use_type": "order_set_trigger", "enabled": true, "config": {"order_set_id": "acs", "findings_only": false}},
  {"consumer": "CDS Order Sets", "value_set_name": "Chest pain", "use_type": "order_set_trigger", "enabled": true, "config": {"order_set_id": "acs", "findings_only": true}},
  {"consumer": "CDS Order Sets", "value_set_name": "Fever", "use_type": "order_set_trigger", "enabled": true, "config": {"order_set_id": "infection-workup", "findings_only": true}},
  {"consumer": "Safety Alerts Engine", "value_set_name": "Sepsis Indicators", "use_type": "order_set_trigger", "enabled": true, "config": {"order_set_id": "sepsis-bundle", "findings_only": false}},

  {"consumer": "Cohort Counts Strip", "value_set_name": "High Acuity ED Presentations", "use_type": "cohort_tile", "enabled": true, "config": {"tile_key": "high-acuity", "label": "High-Acuity", "subtitle": "High-Acuity ED Presentations value set", "description": "chest pain, ischemic stroke, cardiac arrest, acute MI, anaphylaxis, acute respiratory failure, GI hemorrhage, altered mental status, cerebrovascular accident", "order": 10}},

  {"consumer": "Admission Diagnosis Coding", "value_set_name": "CAP Pneumonia Diagnostic", "use_type": "coding_lookup", "enabled": true, "config": {"keywords": ["community-acquired pneumonia", "community acquired pneumonia", "pneumonia", "cap"], "target_code": "385093006", "order": 10}},
  {"consumer": "Admission Diagnosis Coding", "value_set_name": "Ischemic Stroke", "use_type": "coding_lookup", "enabled": true, "config": {"keywords": ["ischemic stroke", "ischaemic stroke", "cerebrovascular accident", "stroke", "cva"], "target_code": "422504002", "order": 20}},
  {"consumer": "Admission Diagnosis Coding", "value_set_name": "Hypertension", "use_type": "coding_lookup", "enabled": true, "config": {"keywords": ["hypertension", "htn"], "target_code": "38341003", "order": 30}},
  {"consumer": "Admission Diagnosis Coding", "value_set_name": "AHA GWTG Hyperlipidemia", "use_type": "coding_lookup", "enabled": true, "config": {"keywords": ["hyperlipidemia", "hyperlipidaemia", "dyslipidemia", "high cholesterol"], "target_code": "55822004", "order": 40}},
  {"consumer": "Admission Diagnosis Coding", "value_set_name": "AHA GWTG Atrial Fibrillation", "use_type": "coding_lookup", "enabled": true, "config": {"keywords": ["atrial fibrillation", "a-fib", "afib"], "target_code": "49436004", "order": 50}}
]
$seed$::jsonb) AS r
ON CONFLICT (consumer, value_set_name, use_type) DO NOTHING;

-- "Finish in SPEHR" wires a packet's use: validate it, make sure a dependency row exists for the consumer and name
-- (unbound; packet_link_binding binds it next, so binding stays audited in one place), and upsert the uses row.
-- Returns the dependency id. Idempotent.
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
  IF t IS NULL OR t NOT IN ('chart_chip', 'condition_alert', 'order_set_trigger', 'cohort_tile', 'coding_lookup') THEN
    RAISE EXCEPTION 'unknown use_type %', coalesce(t, '(none)');
  END IF;
  IF cons = '' OR length(cons) > 200 THEN RAISE EXCEPTION 'use consumer is required (max 200 characters)'; END IF;
  IF nm = '' OR length(nm) > 300 THEN RAISE EXCEPTION 'use value_set_name is required (max 300 characters)'; END IF;
  IF NOT public.value_set_use_config_valid(t, cfg) THEN
    RAISE EXCEPTION 'use config is not valid for %', t;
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
