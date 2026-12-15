-- Wave 1 (docs/use-catalogue/wave1.md): bind three ALREADY-PUBLISHED sets to the consumer that will use them, and say
-- what each one does (value_set_uses). No authoring is needed; the consumers read these rows today:
--
--   Fall                   Patient Condition Flags  chart_chip "Fall"          src/lib/condition-flags.ts (loadChipDefs)
--   Confusional state      Safety Alerts Engine     condition_alert rule 6     src/lib/safety-alerts-engine.ts
--                                                   (HIGH: delirium screen)    (fireConditionAlerts -> usesFor
--   SPEHR Ischemic Stroke  Safety Alerts Engine     condition_alert rule 5,     "condition_alert"; sets by dependency
--                                                   set_order 3 (stroke path)   name via loadConsumerSets)
--
-- Rule 5 keeps its message: conditionAlertRules takes a rule's message and severity from its set_order 1 row
-- (Slurred speech). Ischemic stroke also sits in High-Acuity ED Presentations (rule 3), so a patient with that code
-- gets both alerts; that is intended (rule 3 is generic, rule 5 is the stroke pathway).
--
-- The Ischemic Stroke packet is already `bound` (packet_link_use only wires `imported` packets), so the rows are
-- inserted directly here. Idempotent: an existing dependency for the same consumer and name is bound in place, one is
-- inserted only when none exists, and a uses row that exists (possibly tuned) is never overwritten. A set that is not
-- published is skipped, so nothing here points at a missing set.

-- 1. Dependencies: bind a waiting row of the same consumer and name, if one exists.
UPDATE public.value_set_dependencies d
   SET value_set_id = v.id, updated_at = now()
  FROM (VALUES
    ('Patient Condition Flags', 'Fall'),
    ('Safety Alerts Engine', 'Confusional state'),
    ('Safety Alerts Engine', 'SPEHR Ischemic Stroke')
  ) AS x(consumer, set_name)
  JOIN public.custom_value_sets v ON v.name = x.set_name AND v.status = 'published'
 WHERE d.consumer = x.consumer AND d.value_set_name = x.set_name AND d.value_set_id IS NULL;

-- 2. Dependencies: insert one where the consumer has none of that name.
INSERT INTO public.value_set_dependencies
  (consumer, consumer_file, value_set_id, value_set_name, lookup_mode, required, purpose, notes, created_by_type)
SELECT x.consumer, x.consumer_file, v.id, v.name, 'by_name', false, x.purpose,
       'Wave 1 use catalogue: bound to an already-published set (no authoring)', 'system'
  FROM (VALUES
    ('Patient Condition Flags', 'src/lib/condition-flags.ts', 'Fall',
     'Chart chip "Fall": a fall on record'),
    ('Safety Alerts Engine', 'src/lib/safety-alerts-engine.ts', 'Confusional state',
     'Condition alert rule 6: acute confusion as a current diagnosis prompts a delirium screen'),
    ('Safety Alerts Engine', 'src/lib/safety-alerts-engine.ts', 'SPEHR Ischemic Stroke',
     'Condition alert rule 5: ischemic stroke as a current diagnosis activates the stroke pathway')
  ) AS x(consumer, consumer_file, set_name, purpose)
  JOIN public.custom_value_sets v ON v.name = x.set_name AND v.status = 'published'
 WHERE NOT EXISTS (
   SELECT 1 FROM public.value_set_dependencies d
    WHERE d.consumer = x.consumer AND (d.value_set_name = x.set_name OR d.value_set_id = v.id));

-- 3. Uses: what each binding does. Never overwrites an existing (possibly tuned) row.
INSERT INTO public.value_set_uses (consumer, value_set_name, use_type, config, enabled, notes)
SELECT r->>'consumer', r->>'value_set_name', r->>'use_type', r->'config', true,
       'Wave 1 use catalogue: bound to an already-published set'
  FROM jsonb_array_elements($uses$
[
  {"consumer": "Patient Condition Flags", "value_set_name": "Fall", "use_type": "chart_chip",
   "config": {"label": "Fall", "title": "Fall on record", "order": 135}},
  {"consumer": "Safety Alerts Engine", "value_set_name": "Confusional state", "use_type": "condition_alert",
   "config": {"rule_key": "rule6-acute-confusion",
              "message": "⚠ Acute Confusion — screen for delirium (CAM), review sedatives and anticholinergics, start fall precautions",
              "severity": "HIGH", "kind": "Clinical-Acuity", "rule_order": 6, "set_order": 1}},
  {"consumer": "Safety Alerts Engine", "value_set_name": "SPEHR Ischemic Stroke", "use_type": "condition_alert",
   "config": {"rule_key": "rule5-stroke-signs",
              "message": "🔴 Stroke Warning Sign — immediate neurological assessment, activate the stroke pathway",
              "severity": "CRITICAL", "kind": "Clinical-Acuity", "rule_order": 5, "set_order": 3}}
]
$uses$::jsonb) AS r
 WHERE EXISTS (SELECT 1 FROM public.custom_value_sets v
                WHERE v.name = r->>'value_set_name' AND v.status = 'published')
ON CONFLICT (consumer, value_set_name, use_type) DO NOTHING;
