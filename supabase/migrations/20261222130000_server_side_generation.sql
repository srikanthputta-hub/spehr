-- Department assignment, lab orders and lab results without a browser.
--
-- Until now these came from seedAdmission() / cascadeLab() in src/hooks/useAIAutomation.ts, which only run while a
-- browser tab has the app open. The server-side Auto Doc backfill assigns a department to the few patients it reaches
-- and never orders labs, so nights had no lab orders, no results, and about half the patients with no department.
--
-- generate_admission_workup() runs every minute from pg_cron and, for admitted patients only:
--   1. fills assigned_department when it is NULL (route_department() mirrors routeDepartment());
--   2. orders the same first five labs the browser would, five minutes after admission, when the patient has none;
--   3. results its own orders at 90 seconds and writes the matching lab_results rows.
--
-- No duplicates with a browser open: the browser orders within 80 seconds of an admission, so by five minutes the
-- patient already has labs and is skipped. If a tab is just catching up on an older patient, the test names are the
-- same, and lab_orders_inflight_unique rejects the second copy while the first is open (90 seconds or more, longer
-- than the browser's 80-second schedule). The browser does not cascade rows with ordered_by = 'Auto Doc'.
--
-- Does nothing when system_settings.automation_enabled is false. Rows are normal lab_orders / lab_results rows, so the
-- existing retention purge removes them. Safe to run more than once.

-- First five labs per presentation: 'scenario:*' rows come from src/data/clinical-scenarios.json and match on the
-- complaint; 'department:*' rows come from CATALOG in src/lib/auto-doc-catalog.ts and are the fallback.
-- src/lib/server-side-generation.db.test.ts fails when these drift from the TypeScript.
CREATE TABLE IF NOT EXISTS public.sim_lab_profiles (
  key        text   PRIMARY KEY,
  complaints text[] NOT NULL DEFAULT '{}',   -- lower case, single spaces
  condition  text   NOT NULL,
  labs       jsonb  NOT NULL                 -- value: abnormal[] range with abnormalChance, else inside lo..hi
);
ALTER TABLE public.sim_lab_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sim_lab_profiles FROM PUBLIC, anon, authenticated;

INSERT INTO public.sim_lab_profiles (key, complaints, condition, labs) VALUES
  ('scenario:acs', ARRAY['severe chest pain for the last two hours', 'crushing substernal chest pressure radiating to left arm', 'chest tightness when walking, easing with rest', 'crushing chest pain with sweating and nausea', 'chest pain returning at rest after a stent last year']::text[], 'Acute Coronary Syndrome',
    '[{"loinc":"10839-9","name":"Troponin I","unit":"ng/mL","ref":"<0.04","lo":0,"hi":0.04,"decimals":2,"abnormalChance":0.75,"abnormal":[0.06,3.2],"criticalHigh":0.5},
     {"loinc":"2157-6","name":"Creatine Kinase","unit":"U/L","ref":"30–200","lo":30,"hi":200,"decimals":0,"abnormalChance":0.3,"abnormal":[210,640]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.15,"abnormal":[1.4,2.2]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.15,"abnormal":[3.1,3.4]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.25,"abnormal":[150,290]}]'::jsonb),
  ('scenario:copd_exac', ARRAY['shortness of breath since yesterday evening', 'worsening dyspnea on exertion over the past week', 'worsening wheezing and copd flare-up for three days', 'chronic cough and breathlessness, needing home oxygen']::text[], 'Acute Exacerbation of COPD',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.45,"abnormal":[11.5,17.5]},
     {"loinc":"30934-4","name":"BNP","unit":"pg/mL","ref":"<100","lo":0,"hi":100,"decimals":0,"abnormalChance":0.25,"abnormal":[150,520]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.15,"abnormal":[1.4,2.0]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.2,"abnormal":[3.0,3.4]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.4,"abnormal":[160,300]}]'::jsonb),
  ('scenario:stroke', ARRAY['sudden onset right-sided weakness', 'acute onset slurred speech and facial droop']::text[], 'Acute Ischemic Stroke',
    '[{"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.25,"abnormal":[48,62]},
     {"loinc":"6301-6","name":"INR","unit":"ratio","ref":"0.9–1.1","lo":0.9,"hi":1.1,"decimals":1,"abnormalChance":0.12,"abnormal":[1.5,2.6]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":0.08,"abnormal":[90,140]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.15,"abnormal":[1.4,2.1]},
     {"loinc":"10839-9","name":"Troponin I","unit":"ng/mL","ref":"<0.04","lo":0,"hi":0.04,"decimals":2,"abnormalChance":0.15,"abnormal":[0.05,0.4],"criticalHigh":0.5}]'::jsonb),
  ('scenario:appendicitis', ARRAY['severe abdominal pain, started this morning', 'suspected appendicitis with fever and nausea']::text[], 'Acute Appendicitis',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.75,"abnormal":[12.5,21.0]},
     {"loinc":"1988-5","name":"C-Reactive Protein","unit":"mg/L","ref":"<10","lo":0,"hi":10,"decimals":0,"abnormalChance":0.6,"abnormal":[22,140]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.1,"abnormal":[1.4,1.9]},
     {"loinc":"3040-3","name":"Lipase","unit":"U/L","ref":"0–160","lo":0,"hi":160,"decimals":0,"abnormalChance":0.05,"abnormal":[170,300]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.1,"abnormal":[2.4,3.4]}]'::jsonb),
  ('scenario:pneumonia', ARRAY['persistent fever and productive cough for 4 days', 'productive cough with green sputum and fever for five days', 'fever and fast breathing with confusion in a nursing home resident']::text[], 'Community-Acquired Pneumonia',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.7,"abnormal":[12.8,24.0]},
     {"loinc":"33959-8","name":"Procalcitonin","unit":"ng/mL","ref":"<0.5","lo":0,"hi":0.5,"decimals":2,"abnormalChance":0.45,"abnormal":[0.7,12.0]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.2,"abnormal":[2.3,4.1]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.25,"abnormal":[1.4,2.6]},
     {"loinc":"3094-0","name":"BUN","unit":"mg/dL","ref":"7–20","lo":7,"hi":20,"decimals":0,"abnormalChance":0.35,"abnormal":[24,48]}]'::jsonb),
  ('scenario:sepsis', ARRAY['high-grade fever with chills and confusion since last night', 'septic looking with low blood pressure after a urinary infection']::text[], 'Severe Sepsis',
    '[{"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.85,"abnormal":[2.4,7.0],"criticalHigh":4.0},
     {"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.8,"abnormal":[13.0,28.0]},
     {"loinc":"33959-8","name":"Procalcitonin","unit":"ng/mL","ref":"<0.5","lo":0,"hi":0.5,"decimals":2,"abnormalChance":0.8,"abnormal":[2.5,30.0]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.55,"abnormal":[1.5,3.8]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":0.3,"abnormal":[70,140]}]'::jsonb),
  ('scenario:pyelo', ARRAY['burning with urination and flank pain since yesterday']::text[], 'Acute Pyelonephritis',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.7,"abnormal":[12.5,20.0]},
     {"loinc":"5821-4","name":"Urine WBC","unit":"/HPF","ref":"0–5","lo":0,"hi":5,"decimals":0,"abnormalChance":0.9,"abnormal":[25,250]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.25,"abnormal":[1.4,2.3]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.15,"abnormal":[2.4,3.5]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.35,"abnormal":[160,320]}]'::jsonb),
  ('scenario:gastroenteritis', ARRAY['vomiting and diarrhea for two days with dizziness']::text[], 'Acute Gastroenteritis with Dehydration',
    '[{"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":0.3,"abnormal":[128,134]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.45,"abnormal":[2.8,3.4]},
     {"loinc":"3094-0","name":"BUN","unit":"mg/dL","ref":"7–20","lo":7,"hi":20,"decimals":0,"abnormalChance":0.55,"abnormal":[24,52]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.45,"abnormal":[1.4,2.4]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.2,"abnormal":[150,230]}]'::jsonb),
  ('scenario:hyperglycemia', ARRAY['very high blood sugar with constant thirst and frequent urination']::text[], 'Hyperglycemic Crisis (Type 2 Diabetes)',
    '[{"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.97,"abnormal":[460,880],"criticalHigh":500},
     {"loinc":"2692-2","name":"Serum Osmolality","unit":"mOsm/kg","ref":"275–295","lo":275,"hi":295,"decimals":0,"abnormalChance":0.9,"abnormal":[312,382]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":0.4,"abnormal":[128,134]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.4,"abnormal":[5.3,6.2],"criticalHigh":6.0},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.6,"abnormal":[1.5,3.6]}]'::jsonb),
  ('scenario:anaphylaxis', ARRAY['allergic reaction with hives and swelling after starting a new medicine']::text[], 'Anaphylaxis',
    '[{"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.1,"abnormal":[10.5,11.9]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.1,"abnormal":[3.2,3.4]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.1,"abnormal":[1.4,1.8]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.3,"abnormal":[2.4,4.0]}]'::jsonb),
  ('scenario:syncope', ARRAY['fainting spell at work, now feeling very tired', 'fainting episode with near syncope while standing']::text[], 'Syncope',
    '[{"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.15,"abnormal":[48,62]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.2,"abnormal":[8.8,11.8]},
     {"loinc":"10839-9","name":"Troponin I","unit":"ng/mL","ref":"<0.04","lo":0,"hi":0.04,"decimals":2,"abnormalChance":0.1,"abnormal":[0.05,0.3]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":0.15,"abnormal":[129,134]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.15,"abnormal":[1.4,1.9]}]'::jsonb),
  ('scenario:opioid_od', ARRAY['overdose of pain pills, found drowsy by family']::text[], 'Opioid Analgesic Overdose',
    '[{"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.2,"abnormal":[48,62]},
     {"loinc":"3298-7","name":"Acetaminophen Level","unit":"ug/mL","ref":"<20","lo":0,"hi":20,"decimals":0,"abnormalChance":0.3,"abnormal":[22,95]},
     {"loinc":"2157-6","name":"Creatine Kinase","unit":"U/L","ref":"30–200","lo":30,"hi":200,"decimals":0,"abnormalChance":0.4,"abnormal":[260,1800]},
     {"loinc":"1742-6","name":"ALT","unit":"U/L","ref":"7–56","lo":7,"hi":56,"decimals":0,"abnormalChance":0.15,"abnormal":[70,180]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.2,"abnormal":[1.4,2.2]}]'::jsonb),
  ('scenario:back_pain', ARRAY['sharp lower back pain after a fall this afternoon']::text[], 'Acute Low Back Pain After Fall',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.1,"abnormal":[11.5,14.0]},
     {"loinc":"4537-7","name":"ESR","unit":"mm/h","ref":"0–20","lo":0,"hi":20,"decimals":0,"abnormalChance":0.15,"abnormal":[24,55]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.12,"abnormal":[1.4,1.9]}]'::jsonb),
  ('scenario:afib_rvr', ARRAY['palpitations and a racing heart since this morning', 'heart rate fluctuating with lightheadedness', 'chest discomfort after missing blood thinner doses', 'irregular heartbeat found at routine visit, with fatigue']::text[], 'Atrial Fibrillation with Rapid Ventricular Response',
    '[{"loinc":"3016-3","name":"TSH","unit":"mIU/L","ref":"0.4–4.0","lo":0.4,"hi":4.0,"decimals":2,"abnormalChance":0.2,"abnormal":[0.01,0.3]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.25,"abnormal":[3.0,3.4]},
     {"loinc":"19123-9","name":"Magnesium","unit":"mg/dL","ref":"1.7–2.2","lo":1.7,"hi":2.2,"decimals":1,"abnormalChance":0.3,"abnormal":[1.2,1.6]},
     {"loinc":"10839-9","name":"Troponin I","unit":"ng/mL","ref":"<0.04","lo":0,"hi":0.04,"decimals":2,"abnormalChance":0.2,"abnormal":[0.05,0.4]},
     {"loinc":"30934-4","name":"BNP","unit":"pg/mL","ref":"<100","lo":0,"hi":100,"decimals":0,"abnormalChance":0.4,"abnormal":[180,900]}]'::jsonb),
  ('scenario:hf_exac', ARRAY['worsening heart failure symptoms with leg swelling and fatigue']::text[], 'Acute Decompensated Heart Failure',
    '[{"loinc":"30934-4","name":"BNP","unit":"pg/mL","ref":"<100","lo":0,"hi":100,"decimals":0,"abnormalChance":0.96,"abnormal":[600,3600]},
     {"loinc":"10839-9","name":"Troponin I","unit":"ng/mL","ref":"<0.04","lo":0,"hi":0.04,"decimals":2,"abnormalChance":0.3,"abnormal":[0.05,0.5]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.5,"abnormal":[1.4,3.1]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":0.4,"abnormal":[127,134]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.25,"abnormal":[3.0,3.4]}]'::jsonb),
  ('scenario:htn_urgency', ARRAY['high blood pressure reading with chest pressure and headache']::text[], 'Hypertensive Urgency',
    '[{"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.3,"abnormal":[1.4,2.4]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.2,"abnormal":[3.0,3.4]},
     {"loinc":"10839-9","name":"Troponin I","unit":"ng/mL","ref":"<0.04","lo":0,"hi":0.04,"decimals":2,"abnormalChance":0.1,"abnormal":[0.05,0.2]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.1,"abnormal":[10.0,11.8]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":0.1,"abnormal":[131,134]}]'::jsonb),
  ('scenario:svt', ARRAY['heart pounding and sweating after exercise']::text[], 'Paroxysmal Supraventricular Tachycardia',
    '[{"loinc":"3016-3","name":"TSH","unit":"mIU/L","ref":"0.4–4.0","lo":0.4,"hi":4.0,"decimals":2,"abnormalChance":0.15,"abnormal":[0.01,0.3]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.15,"abnormal":[3.0,3.4]},
     {"loinc":"19123-9","name":"Magnesium","unit":"mg/dL","ref":"1.7–2.2","lo":1.7,"hi":2.2,"decimals":1,"abnormalChance":0.2,"abnormal":[1.3,1.6]},
     {"loinc":"10839-9","name":"Troponin I","unit":"ng/mL","ref":"<0.04","lo":0,"hi":0.04,"decimals":2,"abnormalChance":0.08,"abnormal":[0.05,0.2]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.1,"abnormal":[10.5,11.9]}]'::jsonb),
  ('scenario:sternal_wound', ARRAY['chest wound redness and drainage after bypass surgery']::text[], 'Sternal Wound Infection After Cardiac Surgery',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.8,"abnormal":[12.0,19.0]},
     {"loinc":"1988-5","name":"C-Reactive Protein","unit":"mg/L","ref":"<10","lo":0,"hi":10,"decimals":0,"abnormalChance":0.9,"abnormal":[45,210]},
     {"loinc":"4537-7","name":"ESR","unit":"mm/h","ref":"0–20","lo":0,"hi":20,"decimals":0,"abnormalChance":0.85,"abnormal":[45,110]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.6,"abnormal":[170,320]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.15,"abnormal":[1.4,1.9]}]'::jsonb),
  ('scenario:febrile_neutropenia', ARRAY['fever and chills after chemotherapy two days ago', 'severe low blood counts after chemo with a high temperature']::text[], 'Febrile Neutropenia',
    '[{"loinc":"751-8","name":"Neutrophils, absolute","unit":"10*3/uL","ref":"1.8–7.7","lo":1.8,"hi":7.7,"decimals":1,"abnormalChance":1.0,"abnormal":[0.0,0.9],"criticalLow":0.5},
     {"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":1.0,"abnormal":[0.2,2.8]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.7,"abnormal":[7.0,11.8]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":0.6,"abnormal":[22,140]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.3,"abnormal":[2.3,4.2]}]'::jsonb),
  ('scenario:breast_mass', ARRAY['new painless lump in the breast found last month']::text[], 'Breast Mass, Evaluation',
    '[{"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.1,"abnormal":[10.5,11.9]},
     {"loinc":"17861-6","name":"Calcium","unit":"mg/dL","ref":"8.6–10.2","lo":8.6,"hi":10.2,"decimals":1,"abnormalChance":0.05,"abnormal":[10.4,11.2]},
     {"loinc":"6768-6","name":"Alkaline Phosphatase","unit":"U/L","ref":"44–147","lo":44,"hi":147,"decimals":0,"abnormalChance":0.1,"abnormal":[150,210]},
     {"loinc":"1742-6","name":"ALT","unit":"U/L","ref":"7–56","lo":7,"hi":56,"decimals":0,"abnormalChance":0.08,"abnormal":[60,110]}]'::jsonb),
  ('scenario:chemo_toxicity', ARRAY['nausea and fatigue during cancer treatment', 'mouth sores and poor appetite after chemotherapy', 'dehydration and exhaustion during radiation therapy for cancer']::text[], 'Chemotherapy-Related Nausea, Mucositis and Dehydration',
    '[{"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":0.45,"abnormal":[127,134]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.5,"abnormal":[2.7,3.4]},
     {"loinc":"19123-9","name":"Magnesium","unit":"mg/dL","ref":"1.7–2.2","lo":1.7,"hi":2.2,"decimals":1,"abnormalChance":0.55,"abnormal":[1.1,1.6]},
     {"loinc":"3094-0","name":"BUN","unit":"mg/dL","ref":"7–20","lo":7,"hi":20,"decimals":0,"abnormalChance":0.55,"abnormal":[24,50]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.45,"abnormal":[1.4,2.4]}]'::jsonb),
  ('scenario:neck_mass', ARRAY['growing mass in the neck with unintended weight loss', 'painless lump in the neck with night sweats']::text[], 'Neck Mass, Oncologic Evaluation',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.2,"abnormal":[11.5,15.0]},
     {"loinc":"14804-9","name":"LDH","unit":"U/L","ref":"140–280","lo":140,"hi":280,"decimals":0,"abnormalChance":0.5,"abnormal":[300,820]},
     {"loinc":"4537-7","name":"ESR","unit":"mm/h","ref":"0–20","lo":0,"hi":20,"decimals":0,"abnormalChance":0.55,"abnormal":[35,95]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.4,"abnormal":[9.5,11.8]},
     {"loinc":"17861-6","name":"Calcium","unit":"mg/dL","ref":"8.6–10.2","lo":8.6,"hi":10.2,"decimals":1,"abnormalChance":0.1,"abnormal":[10.4,11.6]}]'::jsonb),
  ('scenario:bone_mets', ARRAY['bone pain and fatigue with known prostate cancer']::text[], 'Bone Pain with Suspected Skeletal Metastases',
    '[{"loinc":"6768-6","name":"Alkaline Phosphatase","unit":"U/L","ref":"44–147","lo":44,"hi":147,"decimals":0,"abnormalChance":0.8,"abnormal":[160,640]},
     {"loinc":"17861-6","name":"Calcium","unit":"mg/dL","ref":"8.6–10.2","lo":8.6,"hi":10.2,"decimals":1,"abnormalChance":0.4,"abnormal":[10.5,13.0],"criticalHigh":13.0},
     {"loinc":"2857-1","name":"PSA","unit":"ng/mL","ref":"0–4.0","lo":0,"hi":4.0,"decimals":1,"abnormalChance":0.9,"abnormal":[11,160]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.5,"abnormal":[8.8,11.8]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.2,"abnormal":[1.4,2.1]}]'::jsonb),
  ('scenario:lung_ca_prog', ARRAY['known lung cancer with increasing fatigue and hoarse voice']::text[], 'Lung Cancer, Progression',
    '[{"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":0.35,"abnormal":[123,134]},
     {"loinc":"17861-6","name":"Calcium","unit":"mg/dL","ref":"8.6–10.2","lo":8.6,"hi":10.2,"decimals":1,"abnormalChance":0.3,"abnormal":[10.4,12.8]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.55,"abnormal":[8.4,11.8]},
     {"loinc":"14804-9","name":"LDH","unit":"U/L","ref":"140–280","lo":140,"hi":280,"decimals":0,"abnormalChance":0.55,"abnormal":[300,780]},
     {"loinc":"6768-6","name":"Alkaline Phosphatase","unit":"U/L","ref":"44–147","lo":44,"hi":147,"decimals":0,"abnormalChance":0.4,"abnormal":[150,320]}]'::jsonb),
  ('scenario:lgi_bleed', ARRAY['rectal bleeding with a known colon tumor']::text[], 'Lower Gastrointestinal Bleeding with Colon Tumor',
    '[{"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.85,"abnormal":[6.6,10.8],"criticalLow":7.0},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":0.15,"abnormal":[100,145]},
     {"loinc":"6301-6","name":"INR","unit":"ratio","ref":"0.9–1.1","lo":0.9,"hi":1.1,"decimals":1,"abnormalChance":0.15,"abnormal":[1.3,2.0]},
     {"loinc":"3094-0","name":"BUN","unit":"mg/dL","ref":"7–20","lo":7,"hi":20,"decimals":0,"abnormalChance":0.4,"abnormal":[24,40]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.2,"abnormal":[2.3,3.6]}]'::jsonb),
  ('scenario:dvt', ARRAY['leg swelling and pain while on cancer treatment']::text[], 'Deep Vein Thrombosis in a Patient with Cancer',
    '[{"loinc":"48065-7","name":"D-dimer","unit":"ug/mL FEU","ref":"<0.50","lo":0,"hi":0.5,"decimals":2,"abnormalChance":0.92,"abnormal":[1.2,9.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":0.3,"abnormal":[60,145]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.15,"abnormal":[1.4,1.9]},
     {"loinc":"6301-6","name":"INR","unit":"ratio","ref":"0.9–1.1","lo":0.9,"hi":1.1,"decimals":1,"abnormalChance":0.1,"abnormal":[1.2,1.6]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.45,"abnormal":[9.0,11.8]}]'::jsonb),
  ('scenario:resp_failure', ARRAY['short of breath at rest with bluish lips', 'oxygen levels dropping at home, using the inhaler more often']::text[], 'Acute Respiratory Failure',
    '[{"loinc":"2703-7","name":"Arterial pO2","unit":"mmHg","ref":"80–100","lo":80,"hi":100,"decimals":0,"abnormalChance":0.9,"abnormal":[42,59],"criticalLow":50},
     {"loinc":"2019-8","name":"Arterial pCO2","unit":"mmHg","ref":"35–45","lo":35,"hi":45,"decimals":0,"abnormalChance":0.6,"abnormal":[50,92],"criticalHigh":80},
     {"loinc":"2744-1","name":"Arterial pH","unit":"","ref":"7.35–7.45","lo":7.35,"hi":7.45,"decimals":2,"abnormalChance":0.7,"abnormal":[7.18,7.34],"criticalLow":7.2},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.3,"abnormal":[2.3,4.0]},
     {"loinc":"30934-4","name":"BNP","unit":"pg/mL","ref":"<100","lo":0,"hi":100,"decimals":0,"abnormalChance":0.3,"abnormal":[160,600]}]'::jsonb),
  ('scenario:asthma', ARRAY['asthma attack not relieved by my inhaler']::text[], 'Acute Asthma Exacerbation',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.3,"abnormal":[11.5,15.5]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.3,"abnormal":[3.0,3.4]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.25,"abnormal":[150,230]},
     {"loinc":"2744-1","name":"Arterial pH","unit":"","ref":"7.35–7.45","lo":7.35,"hi":7.45,"decimals":2,"abnormalChance":0.1,"abnormal":[7.3,7.34]}]'::jsonb),
  ('scenario:pe', ARRAY['gasping for air after a long flight with calf pain', 'sudden sharp pain when breathing in after a long flight']::text[], 'Acute Pulmonary Embolism',
    '[{"loinc":"48065-7","name":"D-dimer","unit":"ug/mL FEU","ref":"<0.50","lo":0,"hi":0.5,"decimals":2,"abnormalChance":0.95,"abnormal":[1.0,8.0]},
     {"loinc":"10839-9","name":"Troponin I","unit":"ng/mL","ref":"<0.04","lo":0,"hi":0.04,"decimals":2,"abnormalChance":0.3,"abnormal":[0.05,0.9],"criticalHigh":0.5},
     {"loinc":"30934-4","name":"BNP","unit":"pg/mL","ref":"<100","lo":0,"hi":100,"decimals":0,"abnormalChance":0.3,"abnormal":[120,700]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.1,"abnormal":[1.4,1.8]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.15,"abnormal":[2.3,3.4]}]'::jsonb),
  ('scenario:ams', ARRAY['unresponsive and barely responding, found by family']::text[], 'Acute Altered Mental Status',
    '[{"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.45,"abnormal":[26,56],"criticalLow":50},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":0.4,"abnormal":[118,133],"criticalLow":120},
     {"loinc":"3094-0","name":"BUN","unit":"mg/dL","ref":"7–20","lo":7,"hi":20,"decimals":0,"abnormalChance":0.6,"abnormal":[28,110]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.6,"abnormal":[1.6,5.2]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.35,"abnormal":[2.4,5.0]}]'::jsonb),
  ('scenario:wrist_fx', ARRAY['fell on ice and broke my wrist']::text[], 'Distal Radius Fracture',
    '[{"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.1,"abnormal":[10.5,11.9]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.12,"abnormal":[1.4,1.8]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":0.08,"abnormal":[3.1,3.4]}]'::jsonb),
  ('scenario:hip_fx', ARRAY['possible hip fracture after slipping on the stairs']::text[], 'Hip Fracture',
    '[{"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.4,"abnormal":[8.4,11.8]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.3,"abnormal":[1.4,2.2]},
     {"loinc":"6301-6","name":"INR","unit":"ratio","ref":"0.9–1.1","lo":0.9,"hi":1.1,"decimals":1,"abnormalChance":0.1,"abnormal":[1.3,2.2]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":0.2,"abnormal":[128,134]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–140","lo":70,"hi":140,"decimals":0,"abnormalChance":0.25,"abnormal":[160,260]}]'::jsonb),
  ('scenario:knee_oa', ARRAY['knee pain and swelling, needs replacement surgery']::text[], 'Knee Osteoarthritis, Preoperative Evaluation',
    '[{"loinc":"4548-4","name":"Hemoglobin A1c","unit":"%","ref":"4.0–5.6","lo":4.0,"hi":5.6,"decimals":1,"abnormalChance":0.4,"abnormal":[6.0,8.8]},
     {"loinc":"1988-5","name":"C-Reactive Protein","unit":"mg/L","ref":"<10","lo":0,"hi":10,"decimals":0,"abnormalChance":0.2,"abnormal":[12,40]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.2,"abnormal":[10.5,11.9]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.2,"abnormal":[1.4,1.9]},
     {"loinc":"6301-6","name":"INR","unit":"ratio","ref":"0.9–1.1","lo":0.9,"hi":1.1,"decimals":1,"abnormalChance":0.05,"abnormal":[1.2,1.5]}]'::jsonb),
  ('scenario:ankle_sprain', ARRAY['twisted ankle playing basketball, cannot walk']::text[], 'Ankle Sprain',
    '[]'::jsonb),
  ('scenario:wrist_sprain', ARRAY['sprained wrist and swelling after a fall']::text[], 'Wrist Sprain',
    '[]'::jsonb),
  ('scenario:shoulder_disloc', ARRAY['shoulder dislocated while lifting']::text[], 'Anterior Shoulder Dislocation',
    '[]'::jsonb),
  ('scenario:post_arthroplasty', ARRAY['joint pain and stiffness after hip replacement']::text[], 'Pain After Hip Arthroplasty',
    '[{"loinc":"1988-5","name":"C-Reactive Protein","unit":"mg/L","ref":"<10","lo":0,"hi":10,"decimals":0,"abnormalChance":0.3,"abnormal":[14,60]},
     {"loinc":"4537-7","name":"ESR","unit":"mm/h","ref":"0–20","lo":0,"hi":20,"decimals":0,"abnormalChance":0.35,"abnormal":[24,70]},
     {"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.1,"abnormal":[11.5,13.5]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.15,"abnormal":[10.8,11.9]}]'::jsonb),
  ('scenario:pji', ARRAY['fever and swelling around a knee replacement']::text[], 'Prosthetic Joint Infection (Knee)',
    '[{"loinc":"26469-7","name":"Synovial Fluid WBC","unit":"/uL","ref":"<200","lo":0,"hi":200,"decimals":0,"abnormalChance":0.95,"abnormal":[3200,64000]},
     {"loinc":"1988-5","name":"C-Reactive Protein","unit":"mg/L","ref":"<10","lo":0,"hi":10,"decimals":0,"abnormalChance":0.97,"abnormal":[85,260]},
     {"loinc":"4537-7","name":"ESR","unit":"mm/h","ref":"0–20","lo":0,"hi":20,"decimals":0,"abnormalChance":0.9,"abnormal":[60,120]},
     {"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.65,"abnormal":[11.8,19.0]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.4,"abnormal":[9.5,11.8]}]'::jsonb),
  ('scenario:acute_monoarthritis', ARRAY['painful swollen joint with redness']::text[], 'Acute Monoarthritis (Septic Arthritis vs Crystal Arthropathy)',
    '[{"loinc":"26469-7","name":"Synovial Fluid WBC","unit":"/uL","ref":"<200","lo":0,"hi":200,"decimals":0,"abnormalChance":0.9,"abnormal":[2500,78000]},
     {"loinc":"3084-1","name":"Uric Acid","unit":"mg/dL","ref":"3.5–7.2","lo":3.5,"hi":7.2,"decimals":1,"abnormalChance":0.4,"abnormal":[7.6,10.8]},
     {"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.5,"abnormal":[11.5,18.0]},
     {"loinc":"1988-5","name":"C-Reactive Protein","unit":"mg/L","ref":"<10","lo":0,"hi":10,"decimals":0,"abnormalChance":0.85,"abnormal":[40,210]},
     {"loinc":"4537-7","name":"ESR","unit":"mm/h","ref":"0–20","lo":0,"hi":20,"decimals":0,"abnormalChance":0.7,"abnormal":[40,110]}]'::jsonb),
  ('scenario:disc_herniation', ARRAY['slipped disc pain after lifting a heavy box']::text[], 'Lumbar Disc Herniation with Radiculopathy',
    '[]'::jsonb),
  ('scenario:rib_fx', ARRAY['car crash injury with multiple broken ribs']::text[], 'Rib Fractures After Trauma',
    '[{"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12.0,"hi":17.0,"decimals":1,"abnormalChance":0.2,"abnormal":[9.4,11.9]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.1,"abnormal":[1.4,1.8]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.1,"abnormal":[2.3,3.1]}]'::jsonb),
  ('scenario:hernia', ARRAY['painful bulge in the groin, possible hernia']::text[], 'Inguinal Hernia',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.15,"abnormal":[11.5,14.5]},
     {"loinc":"2524-7","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":0.1,"abnormal":[2.3,3.0]},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":1,"abnormalChance":0.1,"abnormal":[1.4,1.8]}]'::jsonb),
  ('scenario:cholecystitis', ARRAY['gallbladder attack after a fatty meal']::text[], 'Acute Cholecystitis',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4.0,"hi":11.0,"decimals":1,"abnormalChance":0.7,"abnormal":[12.0,19.0]},
     {"loinc":"1742-6","name":"ALT","unit":"U/L","ref":"7–56","lo":7,"hi":56,"decimals":0,"abnormalChance":0.4,"abnormal":[64,230]},
     {"loinc":"6768-6","name":"Alkaline Phosphatase","unit":"U/L","ref":"44–147","lo":44,"hi":147,"decimals":0,"abnormalChance":0.35,"abnormal":[155,280]},
     {"loinc":"1975-2","name":"Total Bilirubin","unit":"mg/dL","ref":"0.1–1.2","lo":0.1,"hi":1.2,"decimals":1,"abnormalChance":0.4,"abnormal":[1.4,4.2]},
     {"loinc":"3040-3","name":"Lipase","unit":"U/L","ref":"0–160","lo":0,"hi":160,"decimals":0,"abnormalChance":0.12,"abnormal":[170,420]}]'::jsonb),
  ('department:Cardiology', '{}'::text[], 'Acute Coronary Syndrome',
    '[{"loinc":"10839-9","name":"Troponin I","unit":"ng/mL","ref":"<0.04","lo":0,"hi":0.04,"decimals":2,"abnormalChance":1,"abnormal":[0.01,2.5],"criticalHigh":0.51},
     {"loinc":"2157-6","name":"Creatine Kinase","unit":"U/L","ref":"30–200","lo":30,"hi":200,"decimals":0,"abnormalChance":1,"abnormal":[40,600]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":1,"abnormal":[130,148]}]'::jsonb),
  ('department:Neurology', '{}'::text[], 'Acute Ischemic Stroke',
    '[{"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":1,"abnormal":[130,148]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":1,"abnormal":[3.0,5.8]},
     {"loinc":"5902-2","name":"PT/INR","unit":"—","ref":"0.9–1.2","lo":0.9,"hi":1.2,"decimals":1,"abnormalChance":1,"abnormal":[0.9,1.6]}]'::jsonb),
  ('department:Pulmonology', '{}'::text[], 'Community-Acquired Pneumonia',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]}]'::jsonb),
  ('department:Gastroenterology', '{}'::text[], 'Upper GI Bleed',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"5902-2","name":"PT/INR","unit":"—","ref":"0.9–1.2","lo":0.9,"hi":1.2,"decimals":1,"abnormalChance":1,"abnormal":[0.9,1.6]}]'::jsonb),
  ('department:Endocrinology', '{}'::text[], 'Diabetic Ketoacidosis',
    '[{"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":1,"abnormal":[130,148]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":1,"abnormal":[3.0,5.8]},
     {"loinc":"2532-0","name":"Lactate","unit":"mmol/L","ref":"0.5–2.2","lo":0.5,"hi":2.2,"decimals":1,"abnormalChance":1,"abnormal":[1,5]}]'::jsonb),
  ('department:Intensive Care Unit', '{}'::text[], 'Severe Sepsis',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]}]'::jsonb),
  ('department:Emergency Department', '{}'::text[], 'Undifferentiated Acute Presentation',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]}]'::jsonb),
  ('department:Traumatology', '{}'::text[], 'Blunt Trauma',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]}]'::jsonb),
  ('department:General Surgery', '{}'::text[], 'Acute Appendicitis',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]}]'::jsonb),
  ('department:Orthopedic Surgery', '{}'::text[], 'Closed Fracture',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]}]'::jsonb),
  ('department:Neurosurgery', '{}'::text[], 'Traumatic Brain Injury',
    '[{"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":1,"abnormal":[130,148]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":1,"abnormal":[3.0,5.8]}]'::jsonb),
  ('department:Cardiothoracic Surgery', '{}'::text[], 'Aortic Pathology',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]}]'::jsonb),
  ('department:Obstetrics and Gynecology', '{}'::text[], 'Antepartum Hemorrhage',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"3255-7","name":"Fibrinogen","unit":"mg/dL","ref":"200–400","lo":200,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[150,500]}]'::jsonb),
  ('department:Pediatrics', '{}'::text[], 'Pediatric Febrile Illness',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]}]'::jsonb),
  ('department:Family Medicine', '{}'::text[], 'Viral Upper Respiratory Infection',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]}]'::jsonb),
  ('department:Internal Medicine', '{}'::text[], 'Hypertensive Urgency',
    '[{"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]},
     {"loinc":"2951-2","name":"Sodium","unit":"mmol/L","ref":"135–145","lo":135,"hi":145,"decimals":0,"abnormalChance":1,"abnormal":[130,148]},
     {"loinc":"2823-3","name":"Potassium","unit":"mmol/L","ref":"3.5–5.1","lo":3.5,"hi":5.1,"decimals":1,"abnormalChance":1,"abnormal":[3.0,5.8]}]'::jsonb),
  ('department:Oncology', '{}'::text[], 'Oncologic Evaluation',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"14804-9","name":"Lactate Dehydrogenase","unit":"U/L","ref":"140–280","lo":140,"hi":280,"decimals":0,"abnormalChance":1,"abnormal":[120,500]}]'::jsonb),
  ('department:Anesthesiology', '{}'::text[], 'Pre-operative Anesthesia Evaluation',
    '[{"loinc":"6690-2","name":"WBC","unit":"10*3/uL","ref":"4.0–11.0","lo":4,"hi":11,"decimals":1,"abnormalChance":1,"abnormal":[3.5,16]},
     {"loinc":"718-7","name":"Hemoglobin","unit":"g/dL","ref":"12.0–17.0","lo":12,"hi":17,"decimals":1,"abnormalChance":1,"abnormal":[8,17.5]},
     {"loinc":"777-3","name":"Platelets","unit":"10*3/uL","ref":"150–400","lo":150,"hi":400,"decimals":0,"abnormalChance":1,"abnormal":[110,450]},
     {"loinc":"2345-7","name":"Glucose","unit":"mg/dL","ref":"70–110","lo":70,"hi":110,"decimals":0,"abnormalChance":1,"abnormal":[70,260],"criticalHigh":199},
     {"loinc":"2160-0","name":"Creatinine","unit":"mg/dL","ref":"0.6–1.3","lo":0.6,"hi":1.3,"decimals":2,"abnormalChance":1,"abnormal":[0.5,2.4]}]'::jsonb),
  ('department:Dermatology', '{}'::text[], 'Cutaneous Lesion',
    '[]'::jsonb),
  ('department:Radiology', '{}'::text[], 'Diagnostic Imaging Visit',
    '[]'::jsonb),
  ('department:Pathology', '{}'::text[], 'Pathology Consultation',
    '[]'::jsonb),
  ('department:Psychiatry', '{}'::text[], 'Acute Psychiatric Presentation',
    '[]'::jsonb)
ON CONFLICT (key) DO UPDATE
  SET complaints = EXCLUDED.complaints, condition = EXCLUDED.condition, labs = EXCLUDED.labs;

-- Mirrors routeDepartment() in src/lib/chief-complaints.ts: same words, same order, first match wins.
CREATE OR REPLACE FUNCTION public.route_department(p_complaint text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE
    WHEN t ~ 'chest|heart|palpit|syncope|passed out' THEN 'Cardiology'
    WHEN t ~ 'stroke|slurr|droop|weakness|numb|tingl|seizure|headache|migraine' THEN 'Neurology'
    WHEN t ~ 'breath|wheez|cough|asthma|copd|inhaler|gasping' THEN 'Pulmonology'
    WHEN t ~ 'vomit|diarr|abdomin|belly|stomach|stool|constipat|heartburn' THEN 'Gastroenterology'
    WHEN t ~ 'sugar|diabet|thyroid|thirst|polyur' THEN 'Endocrinology'
    WHEN t ~ '\mrash|mole|skin|itchy|lesion' THEN 'Dermatology'
    WHEN t ~ 'lump|tumor|chemo|cancer|mass' THEN 'Oncology'
    WHEN t ~ 'fracture|broke|twist|sprain|dislocat|joint|shoulder|knee|ankle' THEN 'Orthopedic Surgery'
    WHEN t ~ 'head injur|concuss|spinal|disc|sciatica' THEN 'Neurosurgery'
    WHEN t ~ 'crash|fall|trauma|assault|hit' THEN 'Traumatology'
    WHEN t ~ 'appendic|hernia|gallbladder|cholecyst' THEN 'General Surgery'
    WHEN t ~ 'pregnant|labor|contraction|bleeding pelvic|fetal' THEN 'Obstetrics and Gynecology'
    WHEN t ~ 'toddler|child|infant|baby|pediatric' THEN 'Pediatrics'
    WHEN t ~ 'suicid|depress|anxiet|panic|manic|psychos' THEN 'Psychiatry'
    WHEN t ~ 'mri|ct scan|x-ray|imaging' THEN 'Radiology'
    WHEN t ~ 'biopsy|specimen|pathology' THEN 'Pathology'
    WHEN t ~ 'anesthesia|pre-op' THEN 'Anesthesiology'
    WHEN t ~ 'icu|septic|unresponsive|barely respond' THEN 'Intensive Care Unit'
    WHEN t ~ 'emergency|bleeding|overdose|allergic' THEN 'Emergency Department'
    ELSE 'Family Medicine'
  END
  FROM (SELECT lower(coalesce(p_complaint, '')) AS t) s
$$;

CREATE OR REPLACE FUNCTION public.generate_admission_workup() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  n_dept int; n_orders int; n_results int := 0;
  o record; lab jsonb; v numeric; lo numeric; hi numeric; flag text;
BEGIN
  IF NOT COALESCE((SELECT automation_enabled FROM system_settings WHERE id = 1), true)
     OR NOT pg_try_advisory_xact_lock(hashtext('generate_admission_workup')) THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;

  -- SKIP LOCKED here and below: the every-minute order sweep locks the same rows, so never wait on it.
  UPDATE patients SET assigned_department = route_department(chief_complaint)
   WHERE id IN (SELECT id FROM patients
                 WHERE lower(status) = 'admitted' AND assigned_department IS NULL
                   FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n_dept = ROW_COUNT;

  INSERT INTO lab_orders (patient_mrn, patient_name, facility_name, requested_by, test_type, clinical_condition,
                          status, ordered_by, loinc_code, loinc_display, coding_source, coded_at, source,
                          created_by_type)
  SELECT p.mrn, COALESCE(p.name, NULLIF(concat_ws(' ', p.first_name, p.last_name), ''), 'Unknown'), p.facility_name,
         attending_of_record(p.mrn, p.facility_name, p.dept), l->>'name', prof.condition,
         'Ordered', 'Auto Doc', l->>'loinc', l->>'name', 'protocol', now(), 'auto-doc-server', 'automation'
    FROM (SELECT *, COALESCE(assigned_department, route_department(chief_complaint)) AS dept
            FROM patients
           WHERE lower(status) = 'admitted' AND mrn IS NOT NULL
             AND created_at < now() - interval '5 minutes') p
    CROSS JOIN LATERAL (
      SELECT s.condition, s.labs
        FROM sim_lab_profiles s
       WHERE lower(regexp_replace(btrim(p.chief_complaint), '\s+', ' ', 'g')) = ANY (s.complaints)
          OR s.key IN ('department:' || p.dept, 'department:Family Medicine')
       ORDER BY (s.key LIKE 'scenario:%') DESC, (s.key = 'department:' || p.dept) DESC
       LIMIT 1) prof
    CROSS JOIN LATERAL jsonb_array_elements(prof.labs) l
   WHERE NOT EXISTS (SELECT 1 FROM lab_orders x WHERE x.patient_mrn = p.mrn)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n_orders = ROW_COUNT;

  -- sweep_stalled_clinical_orders() may report an order first, with placeholder text and no results_data; results_data
  -- is what marks an order as really resulted, so that placeholder is replaced here.
  FOR o IN SELECT id, patient_mrn, test_type, clinical_condition, loinc_code FROM lab_orders
            WHERE source = 'auto-doc-server' AND results_data IS NULL
              AND created_at < now() - interval '90 seconds'
              FOR UPDATE SKIP LOCKED
  LOOP
    SELECT l INTO lab
      FROM sim_lab_profiles s CROSS JOIN LATERAL jsonb_array_elements(s.labs) l
     WHERE l->>'name' = o.test_type
     ORDER BY (s.condition = o.clinical_condition) DESC, s.key LIMIT 1;
    CONTINUE WHEN lab IS NULL;

    lo := (lab->>'lo')::numeric;
    hi := (lab->>'hi')::numeric;
    v := round((CASE WHEN random() < (lab->>'abnormalChance')::numeric
           THEN (lab#>>'{abnormal,0}')::numeric
                + random()::numeric * ((lab#>>'{abnormal,1}')::numeric - (lab#>>'{abnormal,0}')::numeric)
           ELSE lo + (hi - lo) * (0.1 + 0.8 * random()::numeric) END), (lab->>'decimals')::int);
    flag := CASE WHEN v >= (lab->>'criticalHigh')::numeric OR v <= (lab->>'criticalLow')::numeric THEN 'CRITICAL'
                 WHEN v < lo THEN 'LOW' WHEN v > hi THEN 'HIGH' ELSE 'NORMAL' END;

    UPDATE lab_orders SET
      status = 'Reported',
      collected_at = COALESCE(collected_at, created_at),
      resulted_at = COALESCE(resulted_at, now()),
      result_value = format('%s: %s %s [%s]  (Reference %s %s)', o.test_type, v, lab->>'unit', flag,
                            lab->>'ref', lab->>'unit'),
      results_data = jsonb_build_array(jsonb_build_object(
        'test', o.test_type, 'name', o.test_type, 'analyte', o.test_type, 'value', v, 'unit', lab->>'unit',
        'flag', flag, 'reference', lab->>'ref', 'range', lab->>'ref', 'referenceRange', lab->>'ref',
        'loinc', o.loinc_code))
     WHERE id = o.id;

    INSERT INTO lab_results (mrn, test_name, panel_name, result_value, unit, reference_range, flag, time_drawn,
                             loinc_code, loinc_display, created_by_type)
    SELECT o.patient_mrn, o.test_type, o.test_type, v::text, lab->>'unit', lab->>'ref', flag,
           to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), o.loinc_code, o.test_type, 'automation'
     WHERE NOT EXISTS (SELECT 1 FROM lab_results r WHERE r.mrn = o.patient_mrn AND r.test_name = o.test_type);
    n_results := n_results + 1;
  END LOOP;

  RETURN jsonb_build_object('departments', n_dept, 'lab_orders', n_orders, 'lab_results', n_results);
END $$;
REVOKE ALL ON FUNCTION public.generate_admission_workup() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'generate-admission-workup-1min') THEN
    PERFORM cron.unschedule('generate-admission-workup-1min');
  END IF;
END $$;
SELECT cron.schedule('generate-admission-workup-1min', '* * * * *', $$SELECT public.generate_admission_workup();$$);
