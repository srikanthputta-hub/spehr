-- Medical staff: every facility gets its own physicians, consultants, radiologists and pathologists
-- (fictional people). Replaces the five hard-coded names that served all facilities, and gives the
-- generators and order signatures a real roster to draw from.
-- Source of truth for the rows: src/data/medical-staff.json (kept in step by src/lib/medical-staff.test.ts).

ALTER TABLE public.staff_roster
  ADD COLUMN IF NOT EXISTS specialty      text,
  ADD COLUMN IF NOT EXISTS credentials    text,
  ADD COLUMN IF NOT EXISTS title          text,
  ADD COLUMN IF NOT EXISTS department     text,
  ADD COLUMN IF NOT EXISTS extension      text,
  ADD COLUMN IF NOT EXISTS is_consultant  boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS serves_network boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS staff_roster_facility_name_uq ON public.staff_roster (facility, name);

INSERT INTO public.staff_roster (facility, name, role, specialty, department, credentials, title, extension, is_consultant, serves_network, active, assigned_patient_count, shift_start, shift_end) VALUES
  ('Memorial Hospital', 'Dr. Wendy Ingram, MD', 'physician', 'Emergency Medicine', 'Emergency Department', 'MD', 'Chief of Emergency Medicine', 'x1100', false, false, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Daniel Okafor, MD', 'physician', 'Emergency Medicine', 'Emergency Department', 'MD', 'Attending Physician', 'x1101', false, false, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Adrian Haddad, DO', 'physician', 'Emergency Medicine', 'Emergency Department', 'DO', 'Attending Physician', 'x1102', false, false, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Julia Dunmore, MD', 'physician', 'Hospital Medicine', 'Internal Medicine', 'MD', 'Director, Hospital Medicine', 'x1103', false, false, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Quentin Pellegrino, MD', 'physician', 'Hospital Medicine', 'Internal Medicine', 'MD', 'Hospitalist', 'x1104', false, false, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Hiroshi Iyer, DO', 'physician', 'Hospital Medicine', 'Internal Medicine', 'DO', 'Hospitalist', 'x1105', false, false, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Victor Alvarado, MD', 'physician', 'Family Medicine', 'Family Medicine', 'MD', 'Attending Physician', 'x1106', false, false, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Ximena Tran, MD', 'physician', 'Critical Care Medicine', 'Intensive Care Unit', 'MD', 'Intensivist', 'x1107', true, false, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Camille Xu, MD', 'physician', 'Neurology', 'Neurology', 'MD', 'Consulting Neurologist', 'x1108', true, true, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Leon Novak, MD', 'physician', 'General Surgery', 'General Surgery', 'MD', 'Consulting Surgeon', 'x1109', true, false, true, 0, '07:00', '19:00'),
  ('Memorial Hospital', 'Dr. Rachel Cheng, MD', 'radiologist', 'Diagnostic Radiology', 'Radiology', 'MD', 'Chief of Radiology', 'x1110', false, false, true, 0, '08:00', '18:00'),
  ('Memorial Hospital', 'Dr. Wei Brennan, MD', 'radiologist', 'Diagnostic Radiology', 'Radiology', 'MD', 'Staff Radiologist', 'x1111', false, false, true, 0, '08:00', '18:00'),
  ('Memorial Hospital', 'Dr. Nadia Gutierrez, MD', 'pathologist', 'Anatomic and Clinical Pathology', 'Pathology', 'MD', 'Laboratory Medical Director', 'x1112', false, true, true, 0, '08:00', '18:00'),
  ('City General Infirmary', 'Dr. Gabriel Nakamura, MD', 'physician', 'Cardiology', 'Cardiology', 'MD', 'Chief of Cardiology', 'x2100', false, false, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Katherine Delacroix, MD', 'physician', 'Cardiology', 'Cardiology', 'MD', 'Attending Cardiologist', 'x2101', false, false, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Andre Lombardi, DO', 'physician', 'Cardiology', 'Cardiology', 'DO', 'Attending Cardiologist', 'x2102', false, false, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Samuel Jovanovic, MD', 'physician', 'Interventional Cardiology', 'Cardiology', 'MD', 'Director, Cardiac Catheterization Laboratory', 'x2103', false, false, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Rohan Jennings, MD', 'physician', 'Cardiac Electrophysiology', 'Cardiology', 'MD', 'Electrophysiologist', 'x2104', false, false, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Emmanuel Mbeki, MD', 'physician', 'Cardiothoracic Surgery', 'Cardiothoracic Surgery', 'MD', 'Chief of Cardiac Surgery', 'x2105', true, false, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Elena Whitlock, MD', 'physician', 'Vascular Surgery', 'General Surgery', 'MD', 'Consulting Vascular Surgeon', 'x2106', true, false, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Ethan Ibarra, MD', 'physician', 'Hospital Medicine', 'Internal Medicine', 'MD', 'Hospitalist', 'x2107', false, false, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Owen Archer, DO', 'physician', 'Hospital Medicine', 'Internal Medicine', 'DO', 'Hospitalist', 'x2108', false, false, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Yusuf Castellanos, MD', 'physician', 'Nephrology', 'Internal Medicine', 'MD', 'Consulting Nephrologist', 'x2109', true, true, true, 0, '07:00', '19:00'),
  ('City General Infirmary', 'Dr. Deepa Zielinski, MD', 'radiologist', 'Cardiothoracic Radiology', 'Radiology', 'MD', 'Staff Radiologist', 'x2110', false, false, true, 0, '08:00', '18:00'),
  ('St. Jude Medical Center', 'Dr. Fatima Vasquez, MD', 'physician', 'Medical Oncology', 'Oncology', 'MD', 'Chief of Oncology', 'x3100', false, false, true, 0, '07:00', '19:00'),
  ('St. Jude Medical Center', 'Dr. Kwame Kaplan, MD', 'physician', 'Medical Oncology', 'Oncology', 'MD', 'Attending Oncologist', 'x3101', false, false, true, 0, '07:00', '19:00'),
  ('St. Jude Medical Center', 'Dr. Carlos Eriksen, DO', 'physician', 'Medical Oncology', 'Oncology', 'DO', 'Attending Oncologist', 'x3102', false, false, true, 0, '07:00', '19:00'),
  ('St. Jude Medical Center', 'Dr. Ivan Hawthorne, MD', 'physician', 'Hematology', 'Oncology', 'MD', 'Attending Hematologist', 'x3103', false, false, true, 0, '07:00', '19:00'),
  ('St. Jude Medical Center', 'Dr. Kenji Bianchi, MD', 'physician', 'Radiation Oncology', 'Oncology', 'MD', 'Radiation Oncologist', 'x3104', false, false, true, 0, '07:00', '19:00'),
  ('St. Jude Medical Center', 'Dr. Jasmine Ramaswamy, MD', 'physician', 'Surgical Oncology', 'General Surgery', 'MD', 'Surgical Oncologist', 'x3105', true, false, true, 0, '07:00', '19:00'),
  ('St. Jude Medical Center', 'Dr. Uma Sorensen, MD', 'physician', 'Palliative Medicine', 'Internal Medicine', 'MD', 'Palliative Care Consultant', 'x3106', true, true, true, 0, '07:00', '19:00'),
  ('St. Jude Medical Center', 'Dr. Priya Quinn, MD', 'physician', 'Hospital Medicine', 'Internal Medicine', 'MD', 'Hospitalist', 'x3107', false, false, true, 0, '07:00', '19:00'),
  ('St. Jude Medical Center', 'Dr. Hannah Donovan, MD', 'physician', 'Infectious Diseases', 'Internal Medicine', 'MD', 'Consulting Infectious Diseases Physician', 'x3108', true, true, true, 0, '07:00', '19:00'),
  ('St. Jude Medical Center', 'Dr. Nathan Yamamoto, MD', 'radiologist', 'Oncologic Imaging', 'Radiology', 'MD', 'Staff Radiologist', 'x3109', false, false, true, 0, '08:00', '18:00'),
  ('St. Jude Medical Center', 'Dr. Imani Jablonski, MD', 'pathologist', 'Hematopathology', 'Pathology', 'MD', 'Staff Pathologist', 'x3110', false, false, true, 0, '08:00', '18:00'),
  ('County Health Pavilion', 'Dr. Beatrice Holloway, MD', 'physician', 'Pulmonary Medicine', 'Pulmonology', 'MD', 'Chief of Pulmonary Medicine', 'x4100', false, false, true, 0, '07:00', '19:00'),
  ('County Health Pavilion', 'Dr. Zoe Mahoney, MD', 'physician', 'Pulmonary Medicine', 'Pulmonology', 'MD', 'Attending Pulmonologist', 'x4101', false, false, true, 0, '07:00', '19:00'),
  ('County Health Pavilion', 'Dr. Mei Verma, DO', 'physician', 'Pulmonary Medicine', 'Pulmonology', 'DO', 'Attending Pulmonologist', 'x4102', false, false, true, 0, '07:00', '19:00'),
  ('County Health Pavilion', 'Dr. Amara Underwood, MD', 'physician', 'Critical Care Medicine', 'Intensive Care Unit', 'MD', 'Medical Director, Intensive Care Unit', 'x4103', false, false, true, 0, '07:00', '19:00'),
  ('County Health Pavilion', 'Dr. Olivia Abara, MD', 'physician', 'Critical Care Medicine', 'Intensive Care Unit', 'MD', 'Intensivist', 'x4104', false, false, true, 0, '07:00', '19:00'),
  ('County Health Pavilion', 'Dr. Sofia Lindqvist, DO', 'physician', 'Critical Care Medicine', 'Intensive Care Unit', 'DO', 'Intensivist', 'x4105', false, false, true, 0, '07:00', '19:00'),
  ('County Health Pavilion', 'Dr. Isaac Greaves, MD', 'physician', 'Thoracic Surgery', 'Cardiothoracic Surgery', 'MD', 'Consulting Thoracic Surgeon', 'x4106', true, false, true, 0, '07:00', '19:00'),
  ('County Health Pavilion', 'Dr. Gideon Petrov, MD', 'physician', 'Hospital Medicine', 'Internal Medicine', 'MD', 'Hospitalist', 'x4107', false, false, true, 0, '07:00', '19:00'),
  ('County Health Pavilion', 'Dr. Freya Ustinov, MD', 'radiologist', 'Thoracic Radiology', 'Radiology', 'MD', 'Staff Radiologist', 'x4108', false, false, true, 0, '08:00', '18:00'),
  ('Srik Health Clinic', 'Dr. Umar Fontaine, MD', 'physician', 'Orthopedic Surgery', 'Orthopedic Surgery', 'MD', 'Chief of Orthopedic Surgery', 'x5100', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Lena Bellamy, MD', 'physician', 'Orthopedic Surgery (Joint Reconstruction)', 'Orthopedic Surgery', 'MD', 'Attending Surgeon', 'x5101', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Marcus Thackeray, MD', 'physician', 'Orthopedic Trauma', 'Orthopedic Surgery', 'MD', 'Attending Surgeon', 'x5102', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Bianca Goldberg, DO', 'physician', 'Sports Medicine', 'Orthopedic Surgery', 'DO', 'Attending Surgeon', 'x5103', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Benjamin Fitzgerald, MD', 'physician', 'Orthopedic Spine Surgery', 'Orthopedic Surgery', 'MD', 'Spine Surgeon', 'x5104', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Farid Kowalski, MD', 'physician', 'General Surgery', 'General Surgery', 'MD', 'Chief of General Surgery', 'x5105', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Dana Ellison, MD', 'physician', 'General Surgery', 'General Surgery', 'MD', 'Attending Surgeon', 'x5106', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Tamara Rasmussen, MD', 'physician', 'Anesthesiology', 'Anesthesiology', 'MD', 'Chief of Anesthesiology', 'x5107', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Valerie Zimmerman, DO', 'physician', 'Anesthesiology', 'Anesthesiology', 'DO', 'Attending Anesthesiologist', 'x5108', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Paula Ortega, MD', 'physician', 'Physical Medicine and Rehabilitation', 'Orthopedic Surgery', 'MD', 'Consulting Physiatrist', 'x5109', true, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Helen Caldwell, MD', 'physician', 'Hospital Medicine', 'Internal Medicine', 'MD', 'Perioperative Hospitalist', 'x5110', false, false, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Laila Everett, MD', 'physician', 'Endocrinology', 'Endocrinology', 'MD', 'Consulting Endocrinologist', 'x5111', true, true, true, 0, '07:00', '19:00'),
  ('Srik Health Clinic', 'Dr. Theo Santoro, MD', 'radiologist', 'Musculoskeletal Radiology', 'Radiology', 'MD', 'Staff Radiologist', 'x5112', false, false, true, 0, '08:00', '18:00')
ON CONFLICT (facility, name) DO UPDATE SET role = EXCLUDED.role, specialty = EXCLUDED.specialty, department = EXCLUDED.department, credentials = EXCLUDED.credentials, title = EXCLUDED.title, extension = EXCLUDED.extension, is_consultant = EXCLUDED.is_consultant, serves_network = EXCLUDED.serves_network, active = true;

-- A primary-care physician (family or hospital medicine) of the facility, for the patient's PCP field.
CREATE OR REPLACE FUNCTION public.facility_pcp(p_facility text) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(
    (SELECT name FROM public.staff_roster WHERE facility = p_facility AND role = 'physician' AND active
        AND specialty IN ('Family Medicine','Hospital Medicine') ORDER BY random() LIMIT 1),
    (SELECT name FROM public.staff_roster WHERE role = 'physician' AND active
        AND specialty IN ('Family Medicine','Hospital Medicine') ORDER BY random() LIMIT 1),
    'Dr. Alan Reyes, MD');
$$;

-- An attending (not a visiting consultant) of the facility, for the ordering physician on an admission.
CREATE OR REPLACE FUNCTION public.facility_attending(p_facility text) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(
    (SELECT name FROM public.staff_roster WHERE facility = p_facility AND role = 'physician' AND active AND NOT is_consultant ORDER BY random() LIMIT 1),
    (SELECT name FROM public.staff_roster WHERE role = 'physician' AND active AND NOT is_consultant ORDER BY random() LIMIT 1),
    'Dr. Alan Reyes, MD');
$$;
REVOKE ALL ON FUNCTION public.facility_pcp(text), public.facility_attending(text) FROM PUBLIC, anon, authenticated;

-- Point the two admission generators at the roster instead of the five fixed names (idempotent: a
-- function already patched no longer contains the old text, so this does nothing the second time).
DO $patch$
DECLARE
  fn text; d text; old_pcp constant text := 'pcps[1 + floor(random()*array_length(pcps,1))::int]';
BEGIN
  FOREACH fn IN ARRAY ARRAY['auto_admit_ghost_patient','admit_patient_from_appointment'] LOOP
    SELECT pg_get_functiondef(p.oid) INTO d FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = fn;
    IF d IS NULL OR position(old_pcp in d) = 0 THEN CONTINUE; END IF;
    d := replace(d, 'ordering_doc := ' || old_pcp, 'ordering_doc := public.facility_attending(selected_facility)');
    d := replace(d, old_pcp, 'public.facility_pcp(selected_facility)');
    EXECUTE d;
  END LOOP;
END
$patch$;
