-- Facility specialties: each of the five facilities serves one clinical stream, and the
-- ghost-admission generator draws its cases from data instead of hard-coded arrays.
--
-- Source of truth for the seed rows: src/data/facility-specialties.json (kept in step by
-- src/lib/facility-specialties.test.ts). Every SNOMED CT, ICD-10-CM and RxNorm code below was
-- verified active on 2026-12-07 (tx.fhir.org, UMLS, RxNav).
--
-- Safe by construction: the previous generator is kept as auto_admit_ghost_patient_legacy(), and the
-- new one calls it whenever facility_profiles or ghost_case_templates holds no enabled rows. To roll
-- back, disable every facility_profiles row (or run the commented statements at the end).

CREATE TABLE IF NOT EXISTS public.facility_profiles (
  facility_name   text PRIMARY KEY,
  specialty_key   text NOT NULL,
  specialty_label text NOT NULL,
  own_share       numeric NOT NULL DEFAULT 0.70 CHECK (own_share >= 0 AND own_share <= 1),
  enabled         boolean NOT NULL DEFAULT true,
  sort_order      integer NOT NULL DEFAULT 0
);
COMMENT ON TABLE public.facility_profiles IS
  'The clinical stream each facility serves. own_share is the fraction of its admissions drawn from its own specialty; the rest come from the general stream (comorbid, everyday cases).';

CREATE TABLE IF NOT EXISTS public.ghost_conditions (
  key           text PRIMARY KEY,
  sort_order    integer NOT NULL,
  display_text  text NOT NULL,
  snomed_code   text NOT NULL,
  snomed_display text NOT NULL,
  icd10_code    text NOT NULL,
  icd10_display text NOT NULL,
  med_classes   text[] NOT NULL DEFAULT '{}',
  med_name      text,
  med_dose      text,
  med_route     text,
  med_freq      text,
  med_rxcui     text
);
COMMENT ON TABLE public.ghost_conditions IS
  'Coded chronic conditions the ghost generator can put on a synthetic patient, with the one medication each carries. Codes verified active (SNOMED CT, ICD-10-CM, RxNorm).';

CREATE TABLE IF NOT EXISTS public.ghost_case_templates (
  id            bigserial PRIMARY KEY,
  specialty_key text NOT NULL,
  complaint     text NOT NULL,
  hpi_location  text NOT NULL,
  chronic       text[] NOT NULL DEFAULT '{}',
  weight        integer NOT NULL DEFAULT 1 CHECK (weight > 0),
  min_age       integer NOT NULL DEFAULT 18 CHECK (min_age >= 18),
  max_age       integer NOT NULL DEFAULT 89 CHECK (max_age >= min_age AND max_age <= 120),
  sex           text CHECK (sex IN ('male','female')),
  department    text NOT NULL,
  enabled       boolean NOT NULL DEFAULT true,
  UNIQUE (specialty_key, complaint)
);
COMMENT ON TABLE public.ghost_case_templates IS
  'Adult presentations per specialty for the ghost generator. chronic holds ghost_conditions keys; department is the department the complaint text routes to (checked by a unit test).';

ALTER TABLE public.facility_profiles    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ghost_conditions     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ghost_case_templates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS facility_profiles_read ON public.facility_profiles;
CREATE POLICY facility_profiles_read ON public.facility_profiles FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS ghost_conditions_read ON public.ghost_conditions;
CREATE POLICY ghost_conditions_read ON public.ghost_conditions FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS ghost_case_templates_read ON public.ghost_case_templates;
CREATE POLICY ghost_case_templates_read ON public.ghost_case_templates FOR SELECT TO anon, authenticated USING (true);
GRANT SELECT ON public.facility_profiles, public.ghost_conditions, public.ghost_case_templates TO anon, authenticated;

-- ---- seed: facility profiles ----
INSERT INTO public.facility_profiles (facility_name, specialty_key, specialty_label, own_share, sort_order) VALUES
  ('Memorial Hospital', 'ed_general', 'Emergency and general medicine', 0.7, 1),
  ('City General Infirmary', 'cardiology', 'Cardiology and cardiac surgery', 0.7, 2),
  ('St. Jude Medical Center', 'oncology', 'Oncology (cancer care)', 0.7, 3),
  ('County Health Pavilion', 'pulm_critical', 'Pulmonary and critical care', 0.7, 4),
  ('Srik Health Clinic', 'ortho_surgery', 'Surgery and orthopedics', 0.7, 5)
ON CONFLICT (facility_name) DO UPDATE SET specialty_key = EXCLUDED.specialty_key, specialty_label = EXCLUDED.specialty_label, own_share = EXCLUDED.own_share, sort_order = EXCLUDED.sort_order;

-- ---- seed: coded conditions ----
INSERT INTO public.ghost_conditions (key, sort_order, display_text, snomed_code, snomed_display, icd10_code, icd10_display, med_classes, med_name, med_dose, med_route, med_freq, med_rxcui) VALUES
  ('htn', 1, 'Hypertension', '38341003', 'Hypertensive disorder', 'I10', 'Essential (primary) hypertension', ARRAY['ACE Inhibitor','ARB','Beta Blocker','Calcium Channel Blocker','Diuretic']::text[], 'Lisinopril', '10 mg', 'PO', 'Daily', '29046'),
  ('t2dm', 2, 'Type 2 Diabetes', '44054006', 'Type 2 diabetes mellitus', 'E11.9', 'Type 2 diabetes mellitus without complications', ARRAY['Antidiabetic','Insulin']::text[], 'Metformin', '500 mg', 'PO', 'BID', '6809'),
  ('hld', 3, 'Hyperlipidemia', '55822004', 'Hyperlipidemia', 'E78.5', 'Hyperlipidemia, unspecified', ARRAY['Statin']::text[], 'Atorvastatin', '40 mg', 'PO', 'QHS', '83367'),
  ('cad', 4, 'Coronary Artery Disease', '53741008', 'Coronary arteriosclerosis', 'I25.10', 'Atherosclerotic heart disease of native coronary artery without angina pectoris', ARRAY['Antiplatelet']::text[], 'Aspirin', '81 mg', 'PO', 'Daily', '1191'),
  ('afib', 5, 'Atrial Fibrillation', '49436004', 'Atrial fibrillation', 'I48.91', 'Unspecified atrial fibrillation', ARRAY['Anticoagulant']::text[], 'Apixaban', '5 mg', 'PO', 'BID', '1364430'),
  ('gerd', 6, 'GERD', '235595009', 'Gastroesophageal reflux disease', 'K21.9', 'Gastro-esophageal reflux disease without esophagitis', ARRAY['Proton Pump Inhibitor']::text[], 'Omeprazole', '20 mg', 'PO', 'Daily', '7646'),
  ('copd', 7, 'COPD', '13645005', 'Chronic obstructive pulmonary disease', 'J44.9', 'Chronic obstructive pulmonary disease, unspecified', ARRAY[]::text[], 'Tiotropium', '18 mcg', 'Inhaled', 'Daily', '69120'),
  ('hf', 8, 'Heart Failure', '84114007', 'Heart failure', 'I50.9', 'Heart failure, unspecified', ARRAY[]::text[], 'Furosemide', '40 mg', 'PO', 'Daily', '4603'),
  ('ckd', 9, 'Chronic Kidney Disease', '709044004', 'Chronic kidney disease', 'N18.9', 'Chronic kidney disease, unspecified', ARRAY[]::text[], NULL, NULL, NULL, NULL, NULL),
  ('asthma', 10, 'Asthma', '195967001', 'Asthma', 'J45.909', 'Unspecified asthma, uncomplicated', ARRAY[]::text[], 'Albuterol', '2 puffs', 'Inhaled', 'Q4H PRN', '435'),
  ('oa_knee', 11, 'Osteoarthritis of Knee', '239873007', 'Osteoarthritis of knee', 'M17.9', 'Osteoarthritis of knee, unspecified', ARRAY[]::text[], 'Acetaminophen', '650 mg', 'PO', 'Q6H PRN', '161'),
  ('osteoporosis', 12, 'Osteoporosis', '64859006', 'Osteoporosis', 'M81.0', 'Age-related osteoporosis without current pathological fracture', ARRAY[]::text[], 'Alendronate', '70 mg', 'PO', 'Weekly', '46041'),
  ('ca_breast', 13, 'Breast Cancer', '254837009', 'Malignant neoplasm of breast', 'C50.919', 'Malignant neoplasm of unspecified site of unspecified female breast', ARRAY[]::text[], 'Anastrozole', '1 mg', 'PO', 'Daily', '84857'),
  ('ca_lung', 14, 'Lung Cancer', '363358000', 'Malignant neoplasm of lung', 'C34.90', 'Malignant neoplasm of unspecified part of unspecified bronchus or lung', ARRAY[]::text[], 'Ondansetron', '4 mg', 'PO', 'Q8H PRN', '26225'),
  ('ca_colon', 15, 'Colon Cancer', '363406005', 'Malignant neoplasm of colon', 'C18.9', 'Malignant neoplasm of colon, unspecified', ARRAY[]::text[], 'Ondansetron', '4 mg', 'PO', 'Q8H PRN', '26225'),
  ('ca_prostate', 16, 'Prostate Cancer', '399068003', 'Malignant neoplasm of prostate', 'C61', 'Malignant neoplasm of prostate', ARRAY[]::text[], 'Bicalutamide', '50 mg', 'PO', 'Daily', '83008')
ON CONFLICT (key) DO UPDATE SET sort_order = EXCLUDED.sort_order, display_text = EXCLUDED.display_text, snomed_code = EXCLUDED.snomed_code, snomed_display = EXCLUDED.snomed_display, icd10_code = EXCLUDED.icd10_code, icd10_display = EXCLUDED.icd10_display, med_classes = EXCLUDED.med_classes, med_name = EXCLUDED.med_name, med_dose = EXCLUDED.med_dose, med_route = EXCLUDED.med_route, med_freq = EXCLUDED.med_freq, med_rxcui = EXCLUDED.med_rxcui;

-- ---- seed: case templates ----
INSERT INTO public.ghost_case_templates (specialty_key, complaint, hpi_location, chronic, weight, min_age, max_age, sex, department) VALUES
  ('ed_general', 'Severe chest pain for the last two hours', 'Substernal, radiates to left arm', ARRAY['htn','cad','hld']::text[], 1, 18, 89, NULL, 'Cardiology'),
  ('ed_general', 'Shortness of breath since yesterday evening', 'Diffuse, worse on exertion', ARRAY['copd','htn']::text[], 1, 18, 89, NULL, 'Pulmonology'),
  ('ed_general', 'Sudden onset right-sided weakness', 'Right upper and lower extremity', ARRAY['htn','afib']::text[], 1, 18, 89, NULL, 'Neurology'),
  ('ed_general', 'Severe abdominal pain, started this morning', 'Right lower quadrant', ARRAY['gerd','t2dm']::text[], 1, 18, 89, NULL, 'Gastroenterology'),
  ('ed_general', 'Persistent fever and productive cough for 4 days', 'Diffuse, worse on exertion', ARRAY['copd','htn']::text[], 1, 18, 89, NULL, 'Pulmonology'),
  ('ed_general', 'Crushing substernal chest pressure radiating to left arm', 'Substernal, radiates to left arm', ARRAY['htn','cad','hld']::text[], 1, 18, 89, NULL, 'Cardiology'),
  ('ed_general', 'Worsening dyspnea on exertion over the past week', 'Diffuse, worse on exertion', ARRAY['copd','htn']::text[], 1, 18, 89, NULL, 'Family Medicine'),
  ('ed_general', 'Acute onset slurred speech and facial droop', 'Right upper and lower extremity', ARRAY['htn','afib']::text[], 1, 18, 89, NULL, 'Neurology'),
  ('ed_general', 'Sharp lower back pain after a fall this afternoon', 'Generalized', ARRAY['htn','hld']::text[], 1, 18, 89, NULL, 'Traumatology'),
  ('ed_general', 'High-grade fever with chills and confusion since last night', 'Generalized', ARRAY['htn','hld']::text[], 1, 18, 89, NULL, 'Family Medicine'),
  ('ed_general', 'Burning with urination and flank pain since yesterday', 'Right flank', ARRAY['t2dm','htn']::text[], 1, 18, 89, NULL, 'Family Medicine'),
  ('ed_general', 'Vomiting and diarrhea for two days with dizziness', 'Diffuse abdominal', ARRAY['htn','gerd']::text[], 1, 18, 89, NULL, 'Gastroenterology'),
  ('ed_general', 'Very high blood sugar with constant thirst and frequent urination', 'Generalized', ARRAY['t2dm','htn','hld']::text[], 1, 18, 89, NULL, 'Endocrinology'),
  ('ed_general', 'Allergic reaction with hives and swelling after starting a new medicine', 'Face and trunk', ARRAY['htn']::text[], 1, 18, 89, NULL, 'Emergency Department'),
  ('ed_general', 'Fainting spell at work, now feeling very tired', 'Generalized', ARRAY['htn','t2dm']::text[], 1, 18, 89, NULL, 'Family Medicine'),
  ('ed_general', 'Overdose of pain pills, found drowsy by family', 'Generalized', ARRAY['htn']::text[], 1, 18, 89, NULL, 'Emergency Department'),
  ('cardiology', 'Palpitations and a racing heart since this morning', 'Chest, intermittent', ARRAY['afib','htn']::text[], 2, 40, 89, NULL, 'Cardiology'),
  ('cardiology', 'Chest tightness when walking, easing with rest', 'Substernal, radiates to left arm', ARRAY['cad','hld','htn']::text[], 2, 40, 89, NULL, 'Cardiology'),
  ('cardiology', 'Worsening heart failure symptoms with leg swelling and fatigue', 'Both legs', ARRAY['hf','htn','t2dm']::text[], 2, 50, 89, NULL, 'Cardiology'),
  ('cardiology', 'Fainting episode with near syncope while standing', 'Generalized', ARRAY['htn','afib']::text[], 1, 40, 89, NULL, 'Cardiology'),
  ('cardiology', 'Crushing chest pain with sweating and nausea', 'Substernal, radiates to left arm', ARRAY['cad','hld','htn','t2dm']::text[], 2, 40, 89, NULL, 'Cardiology'),
  ('cardiology', 'Heart rate fluctuating with lightheadedness', 'Chest, intermittent', ARRAY['afib','htn']::text[], 1, 40, 89, NULL, 'Cardiology'),
  ('cardiology', 'Chest discomfort after missing blood thinner doses', 'Substernal, radiates to left arm', ARRAY['afib','htn']::text[], 1, 45, 89, NULL, 'Cardiology'),
  ('cardiology', 'Irregular heartbeat found at routine visit, with fatigue', 'Chest, intermittent', ARRAY['afib','hf']::text[], 1, 50, 89, NULL, 'Cardiology'),
  ('cardiology', 'Chest pain returning at rest after a stent last year', 'Substernal, radiates to left arm', ARRAY['cad','hld','htn']::text[], 1, 45, 89, NULL, 'Cardiology'),
  ('cardiology', 'High blood pressure reading with chest pressure and headache', 'Generalized', ARRAY['htn','ckd']::text[], 1, 40, 89, NULL, 'Cardiology'),
  ('cardiology', 'Heart pounding and sweating after exercise', 'Chest, intermittent', ARRAY['htn','hld']::text[], 1, 30, 80, NULL, 'Cardiology'),
  ('cardiology', 'Chest wound redness and drainage after bypass surgery', 'Sternal incision', ARRAY['cad','t2dm','hld']::text[], 1, 50, 89, NULL, 'Cardiology'),
  ('oncology', 'Fever and chills after chemotherapy two days ago', 'Generalized', ARRAY['ca_breast']::text[], 2, 35, 85, 'female', 'Oncology'),
  ('oncology', 'New painless lump in the breast found last month', 'Breast', ARRAY['ca_breast']::text[], 1, 35, 85, 'female', 'Oncology'),
  ('oncology', 'Nausea and fatigue during cancer treatment', 'Generalized', ARRAY['ca_colon','htn']::text[], 2, 40, 85, NULL, 'Oncology'),
  ('oncology', 'Growing mass in the neck with unintended weight loss', 'Neck', ARRAY['ca_lung']::text[], 1, 45, 85, NULL, 'Oncology'),
  ('oncology', 'Bone pain and fatigue with known prostate cancer', 'Lower back and hips', ARRAY['ca_prostate']::text[], 1, 50, 85, 'male', 'Oncology'),
  ('oncology', 'Mouth sores and poor appetite after chemotherapy', 'Mouth', ARRAY['ca_colon']::text[], 1, 40, 85, NULL, 'Oncology'),
  ('oncology', 'Known lung cancer with increasing fatigue and hoarse voice', 'Throat and chest', ARRAY['ca_lung','copd']::text[], 1, 50, 85, NULL, 'Oncology'),
  ('oncology', 'Rectal bleeding with a known colon tumor', 'Rectum', ARRAY['ca_colon']::text[], 1, 40, 85, NULL, 'Oncology'),
  ('oncology', 'Severe low blood counts after chemo with a high temperature', 'Generalized', ARRAY['ca_lung']::text[], 2, 40, 85, NULL, 'Oncology'),
  ('oncology', 'Painless lump in the neck with night sweats', 'Neck', ARRAY['htn']::text[], 1, 25, 80, NULL, 'Oncology'),
  ('oncology', 'Leg swelling and pain while on cancer treatment', 'Left calf', ARRAY['ca_colon','htn']::text[], 1, 40, 85, NULL, 'Oncology'),
  ('oncology', 'Dehydration and exhaustion during radiation therapy for cancer', 'Generalized', ARRAY['ca_prostate']::text[], 1, 50, 85, 'male', 'Oncology'),
  ('pulm_critical', 'Worsening wheezing and COPD flare-up for three days', 'Diffuse, worse on exertion', ARRAY['copd','htn']::text[], 2, 45, 89, NULL, 'Pulmonology'),
  ('pulm_critical', 'Short of breath at rest with bluish lips', 'Diffuse', ARRAY['copd','hf']::text[], 2, 45, 89, NULL, 'Pulmonology'),
  ('pulm_critical', 'Productive cough with green sputum and fever for five days', 'Diffuse, worse on exertion', ARRAY['copd']::text[], 2, 40, 89, NULL, 'Pulmonology'),
  ('pulm_critical', 'Asthma attack not relieved by my inhaler', 'Diffuse', ARRAY['asthma']::text[], 1, 18, 60, NULL, 'Pulmonology'),
  ('pulm_critical', 'Gasping for air after a long flight with calf pain', 'Left calf and chest', ARRAY['hld']::text[], 1, 25, 80, NULL, 'Pulmonology'),
  ('pulm_critical', 'Unresponsive and barely responding, found by family', 'Generalized', ARRAY['htn','t2dm','ckd']::text[], 1, 50, 89, NULL, 'Intensive Care Unit'),
  ('pulm_critical', 'Oxygen levels dropping at home, using the inhaler more often', 'Diffuse', ARRAY['copd']::text[], 1, 45, 89, NULL, 'Pulmonology'),
  ('pulm_critical', 'Septic looking with low blood pressure after a urinary infection', 'Generalized', ARRAY['t2dm','ckd']::text[], 2, 45, 89, NULL, 'Intensive Care Unit'),
  ('pulm_critical', 'Coughing up blood for two days', 'Diffuse', ARRAY['copd']::text[], 1, 45, 89, NULL, 'Pulmonology'),
  ('pulm_critical', 'Sudden sharp pain when breathing in after a long flight', 'Right chest, pleuritic', ARRAY['hld']::text[], 1, 25, 80, NULL, 'Pulmonology'),
  ('pulm_critical', 'Chronic cough and breathlessness, needing home oxygen', 'Diffuse', ARRAY['copd','hf']::text[], 1, 55, 89, NULL, 'Pulmonology'),
  ('pulm_critical', 'Fever and fast breathing with confusion in a nursing home resident', 'Diffuse', ARRAY['t2dm','ckd']::text[], 1, 65, 89, NULL, 'Pulmonology'),
  ('ortho_surgery', 'Fell on ice and broke my wrist', 'Right wrist', ARRAY['osteoporosis']::text[], 2, 45, 89, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Possible hip fracture after slipping on the stairs', 'Left hip', ARRAY['osteoporosis','htn']::text[], 2, 60, 89, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Knee pain and swelling, needs replacement surgery', 'Right knee', ARRAY['oa_knee']::text[], 2, 50, 89, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Twisted ankle playing basketball, cannot walk', 'Left ankle', ARRAY[]::text[], 1, 18, 45, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Shoulder dislocated while lifting', 'Right shoulder', ARRAY[]::text[], 1, 18, 60, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Joint pain and stiffness after hip replacement', 'Left hip', ARRAY['htn']::text[], 1, 55, 89, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Fever and swelling around a knee replacement', 'Right knee', ARRAY['oa_knee','t2dm']::text[], 1, 55, 89, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Painful swollen joint with redness', 'Left knee', ARRAY['t2dm']::text[], 1, 30, 89, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Sprained wrist and swelling after a fall', 'Left wrist', ARRAY[]::text[], 1, 18, 70, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Slipped disc pain after lifting a heavy box', 'Lower back', ARRAY[]::text[], 1, 25, 70, NULL, 'Neurosurgery'),
  ('ortho_surgery', 'Car crash injury with multiple broken ribs', 'Right chest wall', ARRAY['htn']::text[], 1, 20, 80, NULL, 'Orthopedic Surgery'),
  ('ortho_surgery', 'Suspected appendicitis with fever and nausea', 'Right lower quadrant', ARRAY[]::text[], 1, 18, 60, NULL, 'General Surgery'),
  ('ortho_surgery', 'Painful bulge in the groin, possible hernia', 'Right groin', ARRAY['htn']::text[], 1, 30, 89, NULL, 'General Surgery'),
  ('ortho_surgery', 'Gallbladder attack after a fatty meal', 'Right upper quadrant', ARRAY['hld','t2dm']::text[], 1, 30, 80, NULL, 'General Surgery')
ON CONFLICT (specialty_key, complaint) DO UPDATE SET hpi_location = EXCLUDED.hpi_location, chronic = EXCLUDED.chronic, weight = EXCLUDED.weight, min_age = EXCLUDED.min_age, max_age = EXCLUDED.max_age, sex = EXCLUDED.sex, department = EXCLUDED.department;

-- ---- the picker: one template for one admission ----
CREATE OR REPLACE FUNCTION public._ghost_pick_template(p_specialty text, p_share numeric)
RETURNS public.ghost_case_templates
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  use_key text;
  r public.ghost_case_templates%ROWTYPE;
BEGIN
  -- The general stream is everyone's baseline; a specialty facility draws p_share of its cases from its own stream.
  use_key := CASE WHEN p_specialty = 'ed_general' OR random() < COALESCE(p_share, 0.7) THEN p_specialty ELSE 'ed_general' END;
  SELECT * INTO r FROM public.ghost_case_templates
   WHERE enabled AND specialty_key = use_key
   ORDER BY power(random(), 1.0 / weight) DESC LIMIT 1;
  IF r.id IS NULL AND use_key <> 'ed_general' THEN
    SELECT * INTO r FROM public.ghost_case_templates
     WHERE enabled AND specialty_key = 'ed_general'
     ORDER BY power(random(), 1.0 / weight) DESC LIMIT 1;
  END IF;
  RETURN r;
END;
$function$;
REVOKE ALL ON FUNCTION public._ghost_pick_template(text, numeric) FROM PUBLIC, anon, authenticated;

-- ---- keep the previous generator as the fail-safe ----
DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'auto_admit_ghost_patient_legacy' AND pronamespace = 'public'::regnamespace) THEN
    ALTER FUNCTION public.auto_admit_ghost_patient() RENAME TO auto_admit_ghost_patient_legacy;
  END IF;
END $do$;

-- ---- the generator: same behaviour as before, but facility, complaint, chronic conditions and medications come from the tables ----
CREATE OR REPLACE FUNCTION public.auto_admit_ghost_patient()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    i INT; batch_n INT;
    selected_facility TEXT; v_spec TEXT; v_share NUMERIC; room_label TEXT;
    tpl public.ghost_case_templates%ROWTYPE; cond RECORD;
    new_mrn TEXT; new_first TEXT; new_last TEXT; new_complaint TEXT;
    new_age INT; new_gender TEXT; new_dob DATE;
    picked_chronic TEXT[]; picked_meds TEXT; picked_pmh TEXT;
    hpi_loc TEXT; hpi_char TEXT; hpi_dur TEXT;
    fam_pool TEXT[] := ARRAY['Hypertension','Diabetes','Heart Attack','Stroke','Cancer','Hereditary Disorder','Mental Illness'];
    env_pool TEXT[] := ARRAY['Latex','Iodine','Contrast Dye','Peanuts','Tree Nuts','Shellfish','Pollen','Bee Sting'];
    drug_allergies_pool TEXT[] := ARRAY['Penicillin','Sulfa','Codeine','Morphine','Cefazolin'];
    reactions_pool TEXT[] := ARRAY['Hives','Rash','Anaphylaxis','Nausea','Swelling'];
    streets TEXT[] := ARRAY['Oak St','Maple Ave','Cedar Ln','Pine Rd','Elm Ct','Birch Way','Sunset Blvd','Lakeview Dr'];
    cities TEXT[] := ARRAY['Springfield','Riverton','Lakewood','Fairview','Madison','Georgetown','Salem','Bristol'];
    occupations TEXT[] := ARRAY['Teacher','Construction Worker','Software Engineer','Retired','Nurse','Driver','Accountant','Chef','Electrician','Sales Manager','Farmer','Mechanic'];
    insurers TEXT[] := ARRAY['Blue Cross Blue Shield','Aetna','UnitedHealthcare','Cigna','Humana','Kaiser Permanente','Medicare','Medicaid'];
    pcps TEXT[] := ARRAY['Dr. Alan Reyes, MD','Dr. Priya Shah, DO','Dr. Marcus Lee, MD','Dr. Elena Park, MD','Dr. James O''Connor, MD'];
    relationships TEXT[] := ARRAY['Spouse','Child','Parent','Sibling'];
    surgeries_pool TEXT[] := ARRAY['Appendectomy 2008 — no complications','Cholecystectomy 2015 — uneventful recovery','CABG x3 2019 — tolerated anesthesia well','Hip replacement 2021 — physical therapy completed','None reported'];
    hosp_pool TEXT[] := ARRAY['Admitted 2022 for pneumonia — 4 day stay','ED visit 2023 for chest pain — ruled out MI','Admitted 2020 for DKA — ICU 2 days','No prior admissions'];
    family_notes_pool TEXT[] := ARRAY['Father deceased age 68 — MI. Mother alive, HTN.','Mother — breast cancer. Father — Type 2 DM.','Sibling with stroke at age 55. No other notable hx.','Non-contributory.'];
    aggravating_pool TEXT[] := ARRAY['Exertion','Movement','Deep breathing','Eating','Lying flat'];
    alleviating_pool TEXT[] := ARRAY['Rest','Nitroglycerin','Antacids','Sitting upright','NSAIDs'];
    first_names TEXT[] := ARRAY['James','Mary','Robert','Patricia','John','Linda','Michael','Barbara','William','Elizabeth'];
    last_names TEXT[] := ARRAY['Smith','Johnson','Williams','Brown','Jones','Garcia','Miller','Davis','Rodriguez','Martinez'];
    em_first TEXT; drug_allergy_txt TEXT; env_allergy_txt TEXT;
    is_safety_demo BOOLEAN;
    inserted_mrn TEXT;
    ordering_doc TEXT;
    env_idx1 INT; env_idx2 INT;
    demo_counter INT;
    active_census INT;
    census_cap    CONSTANT INT := 85;
    headroom      INT;
    demo_allergy_code TEXT; demo_allergy_name TEXT; demo_allergy_reaction TEXT;
    demo_med_code TEXT;     demo_med_name TEXT;
    vs_codes JSONB; vs_pick JSONB;
BEGIN
    IF (SELECT automation_enabled FROM system_settings WHERE id = 1) = false THEN RETURN; END IF;

    -- Fail-safe: with no profiles or templates, behave exactly as before.
    IF NOT EXISTS (SELECT 1 FROM public.facility_profiles WHERE enabled)
       OR NOT EXISTS (SELECT 1 FROM public.ghost_case_templates WHERE enabled) THEN
        PERFORM public.auto_admit_ghost_patient_legacy();
        RETURN;
    END IF;

    UPDATE public.bed_management b
       SET status = 'Available', current_patient_mrn = NULL, status_updated_at = NOW()
     WHERE b.current_patient_mrn IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.patients p WHERE p.mrn = b.current_patient_mrn AND lower(p.status) = 'admitted');

    SELECT COUNT(*) INTO active_census FROM public.patients WHERE lower(status) = 'admitted';
    headroom := census_cap - active_census;
    IF headroom <= 0 THEN RETURN; END IF;

    batch_n := 3 + (CASE WHEN random() < 0.47 THEN 1 ELSE 0 END);
    IF batch_n > headroom THEN batch_n := headroom; END IF;

    FOR i IN 1..batch_n LOOP
        SELECT fp.facility_name, fp.specialty_key, fp.own_share
          INTO selected_facility, v_spec, v_share
          FROM public.facility_profiles fp WHERE fp.enabled ORDER BY random() LIMIT 1;

        tpl := public._ghost_pick_template(v_spec, v_share);
        IF tpl.id IS NULL THEN CONTINUE; END IF;

        new_mrn := public.gen_ghost_mrn();
        new_first := first_names[1 + floor(random() * array_length(first_names, 1))::int];
        new_last := last_names[1 + floor(random() * array_length(last_names, 1))::int];
        new_complaint := tpl.complaint;
        new_age := tpl.min_age + floor(random() * (tpl.max_age - tpl.min_age + 1))::int;
        new_gender := COALESCE(tpl.sex, CASE WHEN random() < 0.5 THEN 'male' ELSE 'female' END);
        new_dob := CURRENT_DATE - (new_age || ' years')::interval;
        room_label := NULL;

        hpi_loc := tpl.hpi_location;
        picked_chronic := tpl.chronic;

        hpi_char := (ARRAY['Sharp','Dull','Throbbing','Burning','Crushing','Aching','Stabbing','Pressure'])[1 + floor(random()*8)::int]
                    || ', ' || (ARRAY['Sharp','Dull','Throbbing','Burning','Crushing','Aching','Stabbing','Pressure'])[1 + floor(random()*8)::int];
        hpi_dur := (ARRAY['Constant','Intermittent','Episodic','Progressive'])[1 + floor(random()*4)::int];

        SELECT COALESCE(string_agg(c.med_name || ' ' || c.med_dose || ' ' || c.med_route || ' ' || c.med_freq, '; ' ORDER BY c.sort_order), 'Multivitamin 1 tab PO Daily')
          INTO picked_meds
          FROM public.ghost_conditions c
         WHERE c.key = ANY(picked_chronic) AND c.med_name IS NOT NULL;

        SELECT COALESCE(string_agg(c.display_text, ', ' ORDER BY u.ord), 'None reported')
          INTO picked_pmh
          FROM unnest(picked_chronic) WITH ORDINALITY AS u(k, ord)
          JOIN public.ghost_conditions c ON c.key = u.k;

        em_first := first_names[1 + floor(random() * array_length(first_names, 1))::int];

        drug_allergy_txt := CASE WHEN random() < 0.7
            THEN drug_allergies_pool[1 + floor(random()*array_length(drug_allergies_pool,1))::int]
                 || ' (' || reactions_pool[1 + floor(random()*array_length(reactions_pool,1))::int] || ')'
            ELSE 'NKDA' END;

        env_idx1 := 1 + floor(random()*array_length(env_pool,1))::int;
        env_idx2 := 1 + floor(random()*(array_length(env_pool,1)-1))::int;
        IF env_idx2 >= env_idx1 THEN env_idx2 := env_idx2 + 1; END IF;
        env_allergy_txt := env_pool[env_idx1] || ', ' || env_pool[env_idx2];

        UPDATE public.bed_management
           SET status = 'Occupied', current_patient_mrn = new_mrn, status_updated_at = NOW()
         WHERE id = (
             SELECT id FROM public.bed_management
              WHERE facility_name = selected_facility AND status = 'Available' AND current_patient_mrn IS NULL
              ORDER BY room_number, bed_letter LIMIT 1 FOR UPDATE SKIP LOCKED
         )
         RETURNING room_number || '-' || bed_letter INTO room_label;

        IF room_label IS NULL THEN CONTINUE; END IF;

        UPDATE public.system_settings
           SET ghost_safety_demo_counter = ghost_safety_demo_counter + 1
         WHERE id = 1
         RETURNING ghost_safety_demo_counter INTO demo_counter;
        is_safety_demo := (demo_counter % 6 = 0);

        IF is_safety_demo THEN
            demo_allergy_code := '764146007';
            demo_allergy_name := 'Penicillin';
            demo_allergy_reaction := reactions_pool[1 + floor(random()*array_length(reactions_pool,1))::int];
            demo_med_code := '723';
            demo_med_name := 'Amoxicillin';

            SELECT codes INTO vs_codes FROM public.custom_value_sets
             WHERE name = 'Penicillin/Beta-Lactam Allergens' AND status = 'published' LIMIT 1;
            IF vs_codes IS NOT NULL AND jsonb_array_length(vs_codes) > 0 THEN
                vs_pick := vs_codes -> floor(random() * jsonb_array_length(vs_codes))::int;
                IF vs_pick ? 'code' THEN
                    demo_allergy_code := COALESCE(vs_pick->>'code', demo_allergy_code);
                    demo_allergy_name := COALESCE(NULLIF(vs_pick->>'display',''), demo_allergy_name);
                END IF;
            END IF;

            SELECT codes INTO vs_codes FROM public.custom_value_sets
             WHERE name = 'Penicillin Class Drugs' AND status = 'published' LIMIT 1;
            IF vs_codes IS NOT NULL AND jsonb_array_length(vs_codes) > 0 THEN
                vs_pick := vs_codes -> floor(random() * jsonb_array_length(vs_codes))::int;
                IF vs_pick ? 'code' THEN
                    demo_med_code := COALESCE(vs_pick->>'code', demo_med_code);
                    demo_med_name := COALESCE(NULLIF(vs_pick->>'display',''), demo_med_name);
                END IF;
            END IF;

            drug_allergy_txt := demo_allergy_name || ' (' || demo_allergy_reaction || ')';
        END IF;

        INSERT INTO public.patients (
          mrn, first_name, last_name, name, age, gender, dob, biological_sex,
          gender_identity, status, facility_name, chief_complaint, admission_time, room,
          occupation, address, phone,
          emergency_contact_name, emergency_contact_relationship, emergency_contact_phone,
          insurance_provider, insurance_policy_number, guarantor, primary_care_physician,
          hpi_onset, hpi_location, hpi_duration, hpi_character,
          hpi_aggravating_factors, hpi_alleviating_factors, hpi_severity,
          past_medical_history, past_surgical_history, past_hospitalizations,
          family_history, environmental_allergies, allergies, current_medications
        ) VALUES (
          new_mrn, new_first, new_last, new_first || ' ' || new_last, new_age,
          new_gender, new_dob, new_gender, new_gender, 'Admitted', selected_facility,
          new_complaint, NOW(), room_label,
          occupations[1 + floor(random()*array_length(occupations,1))::int],
          (100 + floor(random()*9900))::text || ' ' || streets[1 + floor(random()*array_length(streets,1))::int] || ', ' || cities[1 + floor(random()*array_length(cities,1))::int],
          '(' || (200 + floor(random()*799))::text || ') ' || (200 + floor(random()*799))::text || '-' || (1000 + floor(random()*8999))::text,
          em_first || ' ' || new_last,
          relationships[1 + floor(random()*array_length(relationships,1))::int],
          '(' || (200 + floor(random()*799))::text || ') ' || (200 + floor(random()*799))::text || '-' || (1000 + floor(random()*8999))::text,
          insurers[1 + floor(random()*array_length(insurers,1))::int],
          'POL-' || (100000 + floor(random()*899999))::text, 'Self',
          pcps[1 + floor(random()*array_length(pcps,1))::int],
          (1 + floor(random()*12))::text || ' hours ago',
          hpi_loc, hpi_dur, hpi_char,
          aggravating_pool[1 + floor(random()*array_length(aggravating_pool,1))::int],
          alleviating_pool[1 + floor(random()*array_length(alleviating_pool,1))::int],
          (5 + floor(random()*5))::int,
          picked_pmh,
          surgeries_pool[1 + floor(random()*array_length(surgeries_pool,1))::int],
          hosp_pool[1 + floor(random()*array_length(hosp_pool,1))::int],
          fam_pool[1 + floor(random()*array_length(fam_pool,1))::int] || '. ' || family_notes_pool[1 + floor(random()*array_length(family_notes_pool,1))::int],
          env_allergy_txt, drug_allergy_txt, picked_meds
        ) ON CONFLICT (mrn) DO NOTHING
        RETURNING mrn INTO inserted_mrn;

        IF inserted_mrn IS NULL THEN CONTINUE; END IF;

        IF is_safety_demo THEN
            INSERT INTO public.allergies (mrn, substance, substance_snomed, reaction, status, coding_source, created_by_type)
            VALUES (inserted_mrn, demo_allergy_name, demo_allergy_code, demo_allergy_reaction, 'active', 'ghost-admission-automation', 'automation')
            ON CONFLICT (mrn, substance) DO UPDATE SET substance_snomed = EXCLUDED.substance_snomed, reaction = EXCLUDED.reaction;
        ELSIF drug_allergy_txt LIKE 'Sulfa%' THEN
            INSERT INTO public.allergies (mrn, substance, substance_snomed, reaction, status, coding_source, created_by_type)
            VALUES (inserted_mrn, 'Sulfa', '372788003',
                    substring(drug_allergy_txt FROM '\((.*)\)'), 'active', 'ghost-admission-automation', 'automation')
            ON CONFLICT (mrn, substance) DO UPDATE SET substance_snomed = EXCLUDED.substance_snomed, reaction = EXCLUDED.reaction;
        END IF;

        ordering_doc := pcps[1 + floor(random()*array_length(pcps,1))::int];

        FOR cond IN
            SELECT * FROM public.ghost_conditions
             WHERE key = ANY(picked_chronic) AND med_name IS NOT NULL
             ORDER BY sort_order
        LOOP
            PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
              cond.med_classes, cond.med_name, cond.med_dose, cond.med_route, cond.med_freq, cond.med_rxcui);
        END LOOP;

        -- Population-health completeness: record the chronic conditions as coded problem-list entries.
        INSERT INTO public.conditions (
            mrn, patient_name, display_text, category, clinical_status,
            verification_status, onset_date, snomed_code, snomed_display,
            icd10_code, icd10_display, coding_source, coded_at, created_by_type
        )
        SELECT inserted_mrn, new_first || ' ' || new_last, c.display_text,
               'problem-list-item', 'active', 'confirmed', now(),
               c.snomed_code, c.snomed_display, c.icd10_code, c.icd10_display,
               'ghost-admission-automation', now(), 'automation'
          FROM public.ghost_conditions c
         WHERE c.key = ANY(picked_chronic);

        IF is_safety_demo THEN
            INSERT INTO public.medication_orders (mrn, patient_mrn, patient_name, drug_name, medication_name, dose, route, frequency, rxnorm_code, rxnorm_display, coding_source, status, ordering_physician, ordered_by, facility_name, created_by_type)
            VALUES (inserted_mrn, inserted_mrn, new_first || ' ' || new_last, demo_med_name, demo_med_name, '500 mg', 'PO', 'TID', demo_med_code, demo_med_name, 'ghost-admission-automation', 'PENDING_VERIFICATION', ordering_doc, ordering_doc, selected_facility, 'automation');
        END IF;
    END LOOP;
END;
$function$;

-- Rollback (kept as a comment): disable every profile and the generator falls back to the previous behaviour.
--   UPDATE public.facility_profiles SET enabled = false;
-- Or restore the old function outright:
--   CREATE OR REPLACE FUNCTION public.auto_admit_ghost_patient() RETURNS void LANGUAGE sql AS 'SELECT public.auto_admit_ghost_patient_legacy()';
