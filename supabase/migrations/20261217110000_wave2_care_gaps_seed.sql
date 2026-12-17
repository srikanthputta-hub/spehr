-- Wave 2, step 3 (docs/use-catalogue/wave2.md): seed the care-gap and order-set uses that no catalogue order can carry.
-- Needs 20261217100000_value_set_uses_care_gaps.sql first (the two use kinds).
--
--   SPEHR Ischemic Stroke           Care Gaps       care_gap "statin-ischemic-stroke": stroke without a statin
--                                                   (expected set SPEHR Statins, a catalogue order; SPEHR Statins' own row
--                                                   is the ACS gap, and a set carries one row per consumer and kind)
--   SPEHR Atrial Fibrillation       Care Gaps       care_gap "anticoagulation-af": AF without an anticoagulant
--                                                   (Anticoagulants; both sets are published)
--   SPEHR Ischemic Stroke           CDS Order Sets  order_set_suggestion "acute-ischemic-stroke"
--   SPEHR Hyperglycemic Crisis      CDS Order Sets  order_set_suggestion "dka-hhs" (wave 1 order; its packet's use is the
--                                                   rule 7 condition alert)
--   SPEHR Acute Pulmonary Embolism  CDS Order Sets  order_set_suggestion "pulmonary-embolism" (wave 1 order; its packet's
--                                                   use is the rule 12 condition alert)
--
-- Readers: src/lib/care-gaps.ts (via src/hooks/useCdsSuggestionsWatcher.ts and the chart's Preventive / Screening
-- widget) and src/hooks/useCdsSuggestionsWatcher.ts (data order sets). Both look a set up by name: bound to the row's
-- consumer, else the published library, so no dependency row is needed, and a row whose sets are not all published
-- yet is silent until they are (the DKA and PE sets, SPEHR Statins). The rows are the TypeScript
-- WAVE2_STEP3_SEEDED_USES (supabase/functions/_shared/use-catalogue.ts; a test compares them). Idempotent: a uses row
-- that exists (possibly tuned, or switched off) is never overwritten. Nothing else is written.

INSERT INTO public.value_set_uses (consumer, value_set_name, use_type, config, enabled, notes)
SELECT r->>'consumer', r->>'value_set_name', r->>'use_type', r->'config', true,
       'Wave 2 use catalogue, step 3: care gaps and data-defined order sets'
  FROM jsonb_array_elements($uses$
[
  {"consumer":"Care Gaps","value_set_name":"SPEHR Ischemic Stroke","use_type":"care_gap","config":{"gap_key":"statin-ischemic-stroke","message":"No statin after ischaemic stroke — start high-intensity atorvastatin unless contraindicated (stroke core measure: statin at discharge)","severity":"MODERATE","condition_set":"SPEHR Ischemic Stroke","expected_set":"SPEHR Statins","lookback_days":365,"rule_order":11}},
  {"consumer":"Care Gaps","value_set_name":"SPEHR Atrial Fibrillation","use_type":"care_gap","config":{"gap_key":"anticoagulation-af","message":"Atrial fibrillation without an anticoagulant — calculate CHA2DS2-VASc and HAS-BLED; anticoagulate if the score is 2 or more and there is no contraindication","severity":"MODERATE","condition_set":"SPEHR Atrial Fibrillation","expected_set":"Anticoagulants","lookback_days":365,"rule_order":50}},
  {"consumer":"CDS Order Sets","value_set_name":"SPEHR Ischemic Stroke","use_type":"order_set_suggestion","config":{"order_set_id":"acute-ischemic-stroke","label":"🔴 Acute Ischaemic Stroke — stroke order set suggested","severity":"red","findings_only":false,"items":[{"kind":"imaging","code":"169069000","display":"CT head without contrast","priority":"STAT"},{"kind":"imaging","code":"241601008","display":"MRI brain","priority":"Routine"},{"kind":"lab","code":"2345-7","display":"Glucose","priority":"STAT"},{"kind":"lab","code":"6301-6","display":"INR","priority":"STAT"},{"kind":"lab","code":"777-3","display":"Platelet count","priority":"STAT"},{"kind":"lab","code":"10839-9","display":"Troponin I","priority":"Routine"},{"kind":"med","code":"1191","display":"Aspirin once haemorrhage is excluded","dose":"325 mg","route":"PO","frequency":"once"},{"kind":"med","code":"83367","display":"Atorvastatin","dose":"80 mg","route":"PO","frequency":"nightly"},{"kind":"med","code":"6185","display":"Labetalol if BP above 185/110 before thrombolysis","dose":"20 mg","route":"IV","frequency":"once, may repeat"},{"kind":"nursing","display":"Bedside swallow screen before anything by mouth"},{"kind":"nursing","display":"Neuro checks and NIHSS every hour"}]}},
  {"consumer":"CDS Order Sets","value_set_name":"SPEHR Hyperglycemic Crisis","use_type":"order_set_suggestion","config":{"order_set_id":"dka-hhs","label":"🔴 DKA / HHS — insulin-infusion order set suggested","severity":"red","findings_only":false,"items":[{"kind":"med","code":"9863","display":"Sodium chloride 0.9% bolus","dose":"1000 mL","route":"IV","frequency":"over 1 h"},{"kind":"med","code":"253182","display":"Insulin regular infusion once potassium is 3.3 or above","dose":"0.1 units/kg/h","route":"IV","frequency":"continuous"},{"kind":"med","code":"8591","display":"Potassium chloride in fluids when potassium is below 5.0","dose":"20 mEq","route":"IV","frequency":"per protocol"},{"kind":"lab","code":"2345-7","display":"Glucose","priority":"STAT"},{"kind":"lab","code":"2823-3","display":"Potassium","priority":"STAT"},{"kind":"lab","code":"2951-2","display":"Sodium","priority":"STAT"},{"kind":"lab","code":"2028-9","display":"Bicarbonate (CO2)","priority":"STAT"},{"kind":"lab","code":"2160-0","display":"Creatinine","priority":"STAT"},{"kind":"nursing","display":"Hourly capillary glucose and strict fluid balance"},{"kind":"nursing","display":"Add dextrose to the fluids when glucose falls below 250 mg/dL"}]}},
  {"consumer":"CDS Order Sets","value_set_name":"SPEHR Acute Pulmonary Embolism","use_type":"order_set_suggestion","config":{"order_set_id":"pulmonary-embolism","label":"🔴 Acute Pulmonary Embolism — PE order set suggested","severity":"red","findings_only":false,"items":[{"kind":"imaging","code":"169070004","display":"CT chest (pulmonary angiogram protocol)","priority":"STAT"},{"kind":"lab","code":"10839-9","display":"Troponin I","priority":"STAT"},{"kind":"lab","code":"30934-4","display":"BNP","priority":"STAT"},{"kind":"lab","code":"6301-6","display":"INR","priority":"STAT"},{"kind":"lab","code":"777-3","display":"Platelet count","priority":"STAT"},{"kind":"lab","code":"2160-0","display":"Creatinine","priority":"STAT"},{"kind":"med","code":"67108","display":"Enoxaparin treatment dose","dose":"1 mg/kg","route":"SubQ","frequency":"every 12 h"},{"kind":"med","code":"5224","display":"Heparin bolus then infusion if thrombolysis may be needed","dose":"60 units/kg","route":"IV","frequency":"bolus"},{"kind":"nursing","display":"Continuous SpO2 and blood pressure monitoring"}]}}
]
$uses$::jsonb) AS r
ON CONFLICT (consumer, value_set_name, use_type) DO NOTHING;
