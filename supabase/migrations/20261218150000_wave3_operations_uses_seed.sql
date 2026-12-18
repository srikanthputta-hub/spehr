-- Wave 3, step 2 (docs/use-catalogue/wave3.md: the PROPOSED operations kinds): seed the uses of the four new kinds
-- (20261218140000_value_set_uses_operations_kinds.sql, apply that first). Every set exists already, so no catalogue
-- order can carry them.
--
--   SPEHR Readmission Risk Conditions (HRRP)  Discharge Follow-Up       follow_up_rule "hrrp-transitional-care":
--                                                                        Primary Care within 7 days (wave 3 order)
--   Type 2 diabetes mellitus                  Discharge Follow-Up       follow_up_rule "diabetes-follow-up":
--                                                                        Endocrinology within 14 days
--   SPEHR Ischemic Stroke                     Discharge Follow-Up       follow_up_rule "stroke-neurology":
--                                                                        Neurology within 14 days
--   Anticoagulants                            Discharge Instructions    "anticoagulant-counselling" (RxNorm: matched on
--                                                                        medication orders)
--   SPEHR Heart Failure                       Discharge Instructions    "heart-failure-self-care" (wave 1 order)
--   COPD                                      Discharge Instructions    "copd-self-care"
--   SPEHR Fall Risk Conditions                Nursing Board Tasks       "fall-precautions" (wave 1 order)
--   Fall                                      Nursing Board Tasks       "fall-precautions" (same task key)
--   SPEHR Ischemic Stroke                     Nursing Board Tasks       "aspiration-precautions"
--   Sepsis Indicators                         Nursing Board Alert Pill  "sepsis-watch"
--   SPEHR Acute Coronary Syndrome             Nursing Board Alert Pill  "cath-lab-alert" (wave 1 order)
--   SPEHR Ischemic Stroke                     Nursing Board Alert Pill  "stroke-alert"
--
-- Readers: supabase/functions/_shared/operations-uses.ts (sets by name, bound to the consumer, else the published
-- library; a row is silent until its set is published), used by ghost-discharge-worker, the discharge summary and the
-- nursing board. No dependency row is needed. The rows are the TypeScript WAVE3_STEP2_SEEDED_USES
-- (supabase/functions/_shared/use-catalogue.ts; a test compares them). Idempotent: a uses row that exists (possibly
-- tuned, or switched off) is never overwritten. Nothing else is written.

INSERT INTO public.value_set_uses (consumer, value_set_name, use_type, config, enabled, notes)
SELECT r->>'consumer', r->>'value_set_name', r->>'use_type', r->'config', true,
       'Wave 3 use catalogue, step 2: operations uses (follow-up, discharge instructions, nursing board)'
  FROM jsonb_array_elements($uses$
[
  {"consumer":"Discharge Follow-Up","value_set_name":"SPEHR Readmission Risk Conditions (HRRP)","use_type":"follow_up_rule","config":{"rule_key":"hrrp-transitional-care","label":"readmission-risk condition (AMI, heart failure, COPD or pneumonia): transitional care visit","specialty":"Primary Care","within_days":7,"severity":"HIGH"}},
  {"consumer":"Discharge Follow-Up","value_set_name":"Type 2 diabetes mellitus","use_type":"follow_up_rule","config":{"rule_key":"diabetes-follow-up","label":"type 2 diabetes: medication review and HbA1c","specialty":"Endocrinology","within_days":14,"severity":"MODERATE"}},
  {"consumer":"Discharge Follow-Up","value_set_name":"SPEHR Ischemic Stroke","use_type":"follow_up_rule","config":{"rule_key":"stroke-neurology","label":"ischaemic stroke: stroke clinic review of secondary prevention","specialty":"Neurology","within_days":14,"severity":"HIGH"}},
  {"consumer":"Discharge Instructions","value_set_name":"Anticoagulants","use_type":"discharge_instruction","config":{"instruction_key":"anticoagulant-counselling","title":"Taking a blood thinner","text":"Take your blood thinner exactly as prescribed and do not stop it unless your doctor tells you to. Get care right away for black or bloody stools, blood in your urine, vomiting blood, a nosebleed that will not stop, or a bad fall or head injury. Do not take aspirin or NSAIDs such as ibuprofen unless your doctor approves. Tell every doctor and dentist that you take it. If you take warfarin, keep your INR blood test appointments and keep the vitamin K in your diet steady.","audience":"patient","order":10}},
  {"consumer":"Discharge Instructions","value_set_name":"SPEHR Heart Failure","use_type":"discharge_instruction","config":{"instruction_key":"heart-failure-self-care","title":"Heart failure: daily self-care","text":"Weigh yourself every morning after using the bathroom and before breakfast, and write it down. Call your doctor if you gain more than 2 to 3 pounds in a day or 5 pounds in a week. Keep sodium under 2,000 mg a day and follow any fluid limit you were given. Take your heart medicines every day. Call your doctor for more swelling in your legs or belly, more shortness of breath, or needing more pillows to sleep. Call 911 for chest pain, severe breathlessness or fainting.","audience":"patient_and_caregiver","order":20}},
  {"consumer":"Discharge Instructions","value_set_name":"COPD","use_type":"discharge_instruction","config":{"instruction_key":"copd-self-care","title":"COPD: inhalers and breathing","text":"Use your inhalers exactly as prescribed; your inhaler technique was checked before discharge. Rinse your mouth after a steroid inhaler and carry your rescue inhaler at all times. Follow your COPD action plan: call your doctor if you need the rescue inhaler more often, your sputum changes colour, or you are more short of breath than usual. If you smoke, stopping is the most important thing you can do; ask about nicotine replacement and free quitline support (1-800-QUIT-NOW).","audience":"patient","order":30}},
  {"consumer":"Nursing Board Tasks","value_set_name":"SPEHR Fall Risk Conditions","use_type":"nursing_task","config":{"task_key":"fall-precautions","label":"Fall precautions","due_hint":"Every shift: Morse scale, bed alarm, hourly rounding","order":10}},
  {"consumer":"Nursing Board Tasks","value_set_name":"Fall","use_type":"nursing_task","config":{"task_key":"fall-precautions","label":"Fall precautions","due_hint":"Every shift: Morse scale, bed alarm, hourly rounding","order":10}},
  {"consumer":"Nursing Board Tasks","value_set_name":"SPEHR Ischemic Stroke","use_type":"nursing_task","config":{"task_key":"aspiration-precautions","label":"Aspiration precautions","due_hint":"Swallow screen before any oral intake; HOB 30 degrees","order":20}},
  {"consumer":"Nursing Board Alert Pill","value_set_name":"Sepsis Indicators","use_type":"board_alert","config":{"pill_key":"sepsis-watch","label":"🚨 Sepsis Watch","severity":"critical","order":10}},
  {"consumer":"Nursing Board Alert Pill","value_set_name":"SPEHR Acute Coronary Syndrome","use_type":"board_alert","config":{"pill_key":"cath-lab-alert","label":"❤️ Cath Lab Alert","severity":"critical","order":20}},
  {"consumer":"Nursing Board Alert Pill","value_set_name":"SPEHR Ischemic Stroke","use_type":"board_alert","config":{"pill_key":"stroke-alert","label":"🧠 Stroke Alert","severity":"critical","order":30}}
]
$uses$::jsonb) AS r
ON CONFLICT (consumer, value_set_name, use_type) DO NOTHING;
