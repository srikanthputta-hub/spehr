-- Wave 2, step 1 (docs/use-catalogue/wave2.md): bind three uses of ALREADY-PUBLISHED sets. No authoring is needed;
-- the consumers read these rows today:
--
--   SPEHR Community Acquired Pneumonia  CDS Order Sets        order_set_trigger "infection-workup"
--                                                             src/hooks/useCdsSuggestionsWatcher.ts (triggerCodesByOrderSet:
--                                                             codes read from the set as bound to "CDS Order Sets")
--   Anticoagulants                      Safety Alerts Engine  drug_pair_alert rule 14, a_set = b_set = Anticoagulants
--                                                             (two DIFFERENT anticoagulants), CRITICAL
--   Anticoagulants                      Safety Alerts Engine  drug_condition_alert rule 16 x SPEHR Ischemic Stroke, HIGH,
--                                                             condition_scope "encounter"
--                                                             src/lib/safety-alerts-engine.ts (runDrugUseRules)
--
-- Rule 14 and Rule 2: Rule 2 (bleeding risk, built in) also paired two anticoagulants. While a drug_pair_alert rule
-- with a_set = b_set = Anticoagulants exists, Rule 2 checks anticoagulant + NSAID only (findBleedingConflict with
-- nsaidOnly), so one pair of orders raises one alert. Heparin under two codes (5224, 235473: both "Heparin" in
-- medication_orders) is one drug for both rules (sameDrug: same name / ingredient word).
--
-- Rule 16, "current" stroke: condition_scope "encounter" reads active encounter diagnoses plus patients.snomed_codes
-- (what the stroke condition alert, rule 5, reads), not every active condition row: a stroke in the medical history on
-- long-term apixaban for AF does not fire. Absent (the wave 1 rules), the scope is "active" as before.
--
-- The CAP set is bound today to Admission Diagnosis Coding only; it gets a "CDS Order Sets" dependency here.
-- Anticoagulants and SPEHR Ischemic Stroke are already bound to the Safety Alerts Engine (the statements below skip
-- them). Idempotent: a waiting dependency of the same consumer and name is bound in place, one is inserted only when
-- none exists, and a uses row that exists (possibly tuned, or switched off) is never overwritten. A row is skipped
-- unless every set it names is published, so nothing here points at a missing set.

-- 1. Dependencies: bind a waiting row of the same consumer and name, if one exists.
UPDATE public.value_set_dependencies d
   SET value_set_id = v.id, updated_at = now()
  FROM (VALUES
    ('CDS Order Sets', 'SPEHR Community Acquired Pneumonia'),
    ('Safety Alerts Engine', 'Anticoagulants'),
    ('Safety Alerts Engine', 'SPEHR Ischemic Stroke')
  ) AS x(consumer, set_name)
  JOIN public.custom_value_sets v ON v.name = x.set_name AND v.status = 'published'
 WHERE d.consumer = x.consumer AND d.value_set_name = x.set_name AND d.value_set_id IS NULL;

-- 2. Dependencies: insert one where the consumer has none of that name.
INSERT INTO public.value_set_dependencies
  (consumer, consumer_file, value_set_id, value_set_name, lookup_mode, required, purpose, notes, created_by_type)
SELECT x.consumer, x.consumer_file, v.id, v.name, x.lookup_mode, false, x.purpose,
       'Wave 2 use catalogue: bound to an already-published set (no authoring)', 'system'
  FROM (VALUES
    ('CDS Order Sets', 'src/hooks/useCdsSuggestionsWatcher.ts', 'SPEHR Community Acquired Pneumonia', 'by_name',
     'Order-set trigger: community-acquired pneumonia suggests the infection-workup order set'),
    ('Safety Alerts Engine', 'src/lib/safety-alerts-engine.ts', 'Anticoagulants', 'drug',
     'Drug pair rule 14 (two different anticoagulants) and drug-condition rule 16 (anticoagulant in acute ischaemic stroke)'),
    ('Safety Alerts Engine', 'src/lib/safety-alerts-engine.ts', 'SPEHR Ischemic Stroke', 'by_name',
     'Condition set of drug-condition rule 16: anticoagulant in acute ischaemic stroke')
  ) AS x(consumer, consumer_file, set_name, lookup_mode, purpose)
  JOIN public.custom_value_sets v ON v.name = x.set_name AND v.status = 'published'
 WHERE NOT EXISTS (
   SELECT 1 FROM public.value_set_dependencies d
    WHERE d.consumer = x.consumer AND (d.value_set_name = x.set_name OR d.value_set_id = v.id));

-- 3. Uses: what each binding does. Never overwrites an existing (possibly tuned) row.
INSERT INTO public.value_set_uses (consumer, value_set_name, use_type, config, enabled, notes)
SELECT r->>'consumer', r->>'value_set_name', r->>'use_type', r->'config', true,
       'Wave 2 use catalogue: bound to an already-published set'
  FROM jsonb_array_elements($uses$
[
  {"consumer": "CDS Order Sets", "value_set_name": "SPEHR Community Acquired Pneumonia", "use_type": "order_set_trigger",
   "config": {"order_set_id": "infection-workup", "findings_only": false}},
  {"consumer": "Safety Alerts Engine", "value_set_name": "Anticoagulants", "use_type": "drug_pair_alert",
   "config": {"rule_key": "rule14-duplicate-anticoagulant",
              "message": "🔴 Duplicate Anticoagulation — two different anticoagulants are active: stop one unless this is a planned bridge; check platelets, haemoglobin and renal function",
              "severity": "CRITICAL", "kind": "Drug-Drug", "a_set": "Anticoagulants", "b_set": "Anticoagulants",
              "rule_order": 14}},
  {"consumer": "Safety Alerts Engine", "value_set_name": "Anticoagulants", "use_type": "drug_condition_alert",
   "config": {"rule_key": "rule16-anticoagulant-acute-stroke",
              "message": "⚠ Anticoagulant in Acute Ischaemic Stroke — confirm no thrombolysis in the last 24 h and repeat imaging for haemorrhagic transformation; prefer prophylactic dosing early unless there is a clear indication",
              "severity": "HIGH", "kind": "Clinical-Acuity", "drug_set": "Anticoagulants",
              "condition_set": "SPEHR Ischemic Stroke", "condition_scope": "encounter", "rule_order": 16}}
]
$uses$::jsonb) AS r
 WHERE NOT EXISTS (
   SELECT 1
     FROM (VALUES (r->>'value_set_name'), (r->'config'->>'a_set'), (r->'config'->>'b_set'),
                  (r->'config'->>'drug_set'), (r->'config'->>'condition_set')) AS n(set_name)
    WHERE n.set_name IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.custom_value_sets v
                       WHERE v.name = n.set_name AND v.status = 'published'))
ON CONFLICT (consumer, value_set_name, use_type) DO NOTHING;
