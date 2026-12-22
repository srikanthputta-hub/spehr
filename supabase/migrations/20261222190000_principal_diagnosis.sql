-- Principal ICD-10-CM diagnosis on invoices: the most specific code the chart supports, R69 only when there is none.
--
-- 1. icd10_billable(): the live definition plus the category headers found in conditions.icd10_code (R06.0, R30, L50
--    and others), which it passed through as if they were complete codes.
-- 2. principal_dx_names(), principal_dx_symptoms(): the diagnosis names and complaint wording of
--    src/lib/principal-diagnosis.ts. principal_diagnosis(mrn): the same order of precedence as principalDiagnosis()
--    there. src/lib/principal-diagnosis.db.test.ts fails when the copies differ.
-- 3. Recodes invoices that are still unpaid and filed under R69. Paid invoices, amounts, charge lines and
--    risk-adjustment lines are not touched. Every change is in data_fix_log under
--    '[r69-principal-diagnosis-2026-12-22]' with the old value, so it can be put back.
-- Safe to run again.

CREATE OR REPLACE FUNCTION public.icd10_billable(p_code text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN c = '' THEN NULL
    WHEN c = 'C80' THEN 'C80.1'
    WHEN c = 'E10' THEN 'E10.9'
    WHEN c = 'E10.1' THEN 'E10.10'
    WHEN c = 'E11' THEN 'E11.9'
    WHEN c = 'E11.0' THEN 'E11.00'
    WHEN c = 'E11.1' THEN 'E11.10'
    WHEN c = 'E13.1' THEN 'E13.10'
    WHEN c = 'I26.0' THEN 'I26.09'
    WHEN c = 'I26.9' THEN 'I26.99'
    WHEN c = 'I71.4' THEN 'I71.40'
    WHEN c = 'I95' THEN 'I95.9'
    WHEN c = 'J96.0' THEN 'J96.00'
    WHEN c = 'J96.2' THEN 'J96.20'
    WHEN c = 'K35' THEN 'K35.80'
    WHEN c = 'K35.2' THEN 'K35.209'
    WHEN c = 'K35.20' THEN 'K35.209'
    WHEN c = 'K35.21' THEN 'K35.219'
    WHEN c = 'K35.3' THEN 'K35.30'
    WHEN c = 'K35.8' THEN 'K35.80'
    WHEN c = 'K35.89' THEN 'K35.890'
    WHEN c = 'K40' THEN 'K40.90'
    WHEN c = 'K40.0' THEN 'K40.00'
    WHEN c = 'K40.1' THEN 'K40.10'
    WHEN c = 'K40.9' THEN 'K40.90'
    WHEN c = 'K46' THEN 'K46.9'
    WHEN c = 'K80.0' THEN 'K80.00'
    WHEN c = 'K56.6' THEN 'K56.609'
    WHEN c = 'L50' THEN 'L50.9'
    WHEN c = 'M25.5' THEN 'M25.50'
    WHEN c = 'M25.53' THEN 'M25.539'
    WHEN c = 'M25.56' THEN 'M25.569'
    WHEN c = 'M54.5' THEN 'M54.50'
    WHEN c = 'M84.35' THEN 'M84.359A'
    WHEN c = 'M84.359' THEN 'M84.359A'
    WHEN c = 'R05' THEN 'R05.9'
    WHEN c = 'R06.0' THEN 'R06.00'
    WHEN c = 'R30' THEN 'R30.9'
    WHEN c = 'R35' THEN 'R35.89'
    WHEN c = 'R51' THEN 'R51.9'
    WHEN c = 'R65.2' THEN 'R65.20'
    WHEN c = 'S06' THEN 'S06.9X0A'
    WHEN c = 'S06.9' THEN 'S06.9X0A'
    WHEN c = 'S52.5' THEN 'S52.509A'
    WHEN c = 'S63.50' THEN 'S63.509A'
    WHEN c = 'S63.501' THEN 'S63.501A'
    WHEN c = 'S63.502' THEN 'S63.502A'
    WHEN c = 'S63.59' THEN 'S63.599A'
    WHEN c = 'S72.00' THEN 'S72.009A'
    WHEN c = 'S93.4' THEN 'S93.409A'
    WHEN c = 'S93.40' THEN 'S93.409A'
    WHEN c = 'S93.402' THEN 'S93.402A'
    WHEN c = 'S93.411' THEN 'S93.411A'
    WHEN c = 'S93.412' THEN 'S93.412A'
    WHEN c = 'S93.421' THEN 'S93.421A'
    WHEN c = 'S93.422' THEN 'S93.422A'
    WHEN c = 'S93.431' THEN 'S93.431A'
    WHEN c = 'S93.432' THEN 'S93.432A'
    WHEN c = 'S93.49' THEN 'S93.499A'
    WHEN c = 'T07' THEN 'T07.XXXA'
    WHEN c = 'T67.1' THEN 'T67.1XXA'
    WHEN c = 'T78.2' THEN 'T78.2XXA'
    WHEN c = 'T78.40' THEN 'T78.40XA'
    WHEN c = 'W19' THEN 'W19.XXXA'
    WHEN c ~ '^(S[0-9][0-9]|T[0-24-7][0-9]|T3[3-9]|T8[0-58]|[WX][0-9][0-9]|Y[0-3][0-9]|M80|M84\.[3-6])' AND length(replace(c, '.', '')) < 7 THEN NULL
    ELSE c END
  FROM (SELECT upper(btrim(COALESCE(p_code, ''))) AS c) x
$function$;

CREATE OR REPLACE FUNCTION public.principal_dx_names()
 RETURNS TABLE(name text, code text, display text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  VALUES
    ('ischemic stroke', 'I63.9', 'Cerebral infarction, unspecified'),
    ('cerebrovascular accident', 'I63.9', 'Cerebral infarction, unspecified'),
    ('heart failure', 'I50.9', 'Heart failure, unspecified'),
    ('congestive heart failure', 'I50.9', 'Heart failure, unspecified'),
    ('chronic kidney disease', 'N18.9', 'Chronic kidney disease, unspecified'),
    ('acute kidney injury', 'N17.9', 'Acute kidney failure, unspecified'),
    ('type 2 diabetes mellitus', 'E11.9', 'Type 2 diabetes mellitus without complications'),
    ('diabetes mellitus', 'E11.9', 'Type 2 diabetes mellitus without complications'),
    ('type 1 diabetes mellitus', 'E10.9', 'Type 1 diabetes mellitus without complications'),
    ('ketoacidosis due to diabetes mellitus', 'E11.10', 'Type 2 diabetes mellitus with ketoacidosis without coma'),
    ('atrial fibrillation', 'I48.91', 'Unspecified atrial fibrillation'),
    ('chronic obstructive pulmonary disease', 'J44.9', 'Chronic obstructive pulmonary disease, unspecified'),
    ('acute exacerbation of chronic obstructive airways disease', 'J44.1', 'Chronic obstructive pulmonary disease with (acute) exacerbation'),
    ('asthma', 'J45.909', 'Unspecified asthma, uncomplicated'),
    ('pneumonia', 'J18.9', 'Pneumonia, unspecified organism'),
    ('community acquired pneumonia', 'J18.9', 'Pneumonia, unspecified organism'),
    ('upper respiratory infection', 'J06.9', 'Acute upper respiratory infection, unspecified'),
    ('sepsis', 'A41.9', 'Sepsis, unspecified organism'),
    ('septic shock', 'A41.9', 'Sepsis, unspecified organism'),
    ('acute appendicitis', 'K35.80', 'Unspecified acute appendicitis'),
    ('appendicitis', 'K37', 'Unspecified appendicitis'),
    ('myocardial infarction', 'I21.9', 'Acute myocardial infarction, unspecified'),
    ('acute coronary syndrome', 'I24.9', 'Acute ischemic heart disease, unspecified'),
    ('coronary arteriosclerosis', 'I25.10', 'Atherosclerotic heart disease of native coronary artery without angina pectoris'),
    ('pulmonary embolism', 'I26.99', 'Other pulmonary embolism without acute cor pulmonale'),
    ('hypertension', 'I10', 'Essential (primary) hypertension'),
    ('hyperlipidemia', 'E78.5', 'Hyperlipidemia, unspecified'),
    ('epilepsy', 'G40.909', 'Epilepsy, unspecified, not intractable'),
    ('hypothyroidism', 'E03.9', 'Hypothyroidism, unspecified'),
    ('depressive disorder', 'F32.9', 'Major depressive disorder, single episode, unspecified'),
    ('anxiety', 'F41.9', 'Anxiety disorder, unspecified'),
    ('gastroesophageal reflux disease', 'K21.9', 'Gastro-esophageal reflux disease without esophagitis'),
    ('urinary tract infection', 'N39.0', 'Urinary tract infection, site not specified'),
    ('osteoporosis', 'M81.0', 'Age-related osteoporosis without current pathological fracture'),
    ('osteoarthritis of knee', 'M17.9', 'Osteoarthritis of knee, unspecified'),
    ('malignant neoplasm of breast', 'C50.919', 'Malignant neoplasm of unspecified site of unspecified female breast'),
    ('malignant neoplasm of lung', 'C34.90', 'Malignant neoplasm of unspecified part of unspecified bronchus or lung'),
    ('malignant neoplasm of colon', 'C18.9', 'Malignant neoplasm of colon, unspecified'),
    ('malignant neoplasm of prostate', 'C61', 'Malignant neoplasm of prostate'),
    ('dehydration', 'E86.0', 'Dehydration'),
    ('fever', 'R50.9', 'Fever, unspecified'),
    ('chest pain', 'R07.9', 'Chest pain, unspecified'),
    ('dyspnea', 'R06.00', 'Dyspnea, unspecified'),
    ('abdominal pain', 'R10.9', 'Unspecified abdominal pain'),
    ('headache', 'R51.9', 'Headache, unspecified'),
    ('nausea', 'R11.0', 'Nausea'),
    ('vomiting', 'R11.10', 'Vomiting, unspecified'),
    ('diarrhea', 'R19.7', 'Diarrhea, unspecified'),
    ('palpitations', 'R00.2', 'Palpitations'),
    ('fatigue', 'R53.83', 'Other fatigue'),
    ('viral upper respiratory infection', 'J06.9', 'Acute upper respiratory infection, unspecified'),
    ('hypertensive urgency', 'I16.0', 'Hypertensive urgency'),
    ('pediatric febrile illness', 'R50.9', 'Fever, unspecified'),
    ('severe sepsis', 'A41.9', 'Sepsis, unspecified organism'),
    ('blunt trauma', 'T07.XXXA', 'Unspecified multiple injuries, initial encounter'),
    ('acute ischemic stroke', 'I63.9', 'Cerebral infarction, unspecified'),
    ('oncologic evaluation', 'Z03.89', 'Encounter for observation for other suspected diseases and conditions ruled out'),
    ('cutaneous lesion', 'L98.9', 'Disorder of the skin and subcutaneous tissue, unspecified'),
    ('upper gi bleed', 'K92.2', 'Gastrointestinal hemorrhage, unspecified'),
    ('diabetic ketoacidosis', 'E11.10', 'Type 2 diabetes mellitus with ketoacidosis without coma'),
    ('community-acquired pneumonia', 'J18.9', 'Pneumonia, unspecified organism'),
    ('closed fracture', 'S82.001A', 'Unspecified fracture of right patella, initial encounter for closed fracture'),
    ('traumatic brain injury', 'S06.9X0A', 'Unspecified intracranial injury without loss of consciousness, initial encounter'),
    ('aortic pathology', 'I71.40', 'Abdominal aortic aneurysm, without rupture, unspecified'),
    ('antepartum hemorrhage', 'O46.90', 'Antepartum hemorrhage, unspecified, unspecified trimester'),
    ('diagnostic imaging visit', 'Z01.89', 'Encounter for other specified special examinations'),
    ('pathology consultation', 'Z01.89', 'Encounter for other specified special examinations'),
    ('pre-operative anesthesia evaluation', 'Z01.818', 'Encounter for other preprocedural examination'),
    ('acute psychiatric presentation', 'F32.9', 'Major depressive disorder, single episode, unspecified'),
    ('acute exacerbation of copd', 'J44.1', 'Chronic obstructive pulmonary disease with (acute) exacerbation'),
    ('acute pyelonephritis', 'N10', 'Acute pyelonephritis'),
    ('acute gastroenteritis with dehydration', 'A09', 'Infectious gastroenteritis and colitis, unspecified'),
    ('hyperglycemic crisis (type 2 diabetes)', 'E11.65', 'Type 2 diabetes mellitus with hyperglycemia'),
    ('anaphylaxis', 'T78.2XXA', 'Anaphylactic shock, unspecified, initial encounter'),
    ('syncope', 'R55', 'Syncope and collapse'),
    ('opioid analgesic overdose', 'T40.2X1A', 'Poisoning by other opioids, accidental (unintentional), initial encounter'),
    ('acute low back pain after fall', 'M54.50', 'Low back pain, unspecified'),
    ('atrial fibrillation with rapid ventricular response', 'I48.91', 'Unspecified atrial fibrillation'),
    ('acute decompensated heart failure', 'I50.9', 'Heart failure, unspecified'),
    ('paroxysmal supraventricular tachycardia', 'I47.10', 'Supraventricular tachycardia, unspecified'),
    ('sternal wound infection after cardiac surgery', 'T81.49XA', 'Infection following a procedure, other surgical site, initial encounter'),
    ('febrile neutropenia', 'D70.1', 'Agranulocytosis secondary to cancer chemotherapy'),
    ('breast mass, evaluation', 'N63.0', 'Unspecified lump in unspecified breast'),
    ('chemotherapy-related nausea, mucositis and dehydration', 'E86.0', 'Dehydration'),
    ('neck mass, oncologic evaluation', 'R22.1', 'Localized swelling, mass and lump, neck'),
    ('bone pain with suspected skeletal metastases', 'C79.51', 'Secondary malignant neoplasm of bone'),
    ('lung cancer, progression', 'C34.90', 'Malignant neoplasm of unspecified part of unspecified bronchus or lung'),
    ('lower gastrointestinal bleeding with colon tumor', 'K92.2', 'Gastrointestinal hemorrhage, unspecified'),
    ('deep vein thrombosis in a patient with cancer', 'I82.409', 'Acute embolism and thrombosis of unspecified deep veins of unspecified lower extremity'),
    ('acute respiratory failure', 'J96.01', 'Acute respiratory failure with hypoxia'),
    ('acute asthma exacerbation', 'J45.901', 'Unspecified asthma with (acute) exacerbation'),
    ('acute pulmonary embolism', 'I26.99', 'Other pulmonary embolism without acute cor pulmonale'),
    ('acute altered mental status', 'R41.82', 'Altered mental status, unspecified'),
    ('distal radius fracture', 'S52.501A', 'Unspecified fracture of the lower end of right radius, initial encounter for closed fracture'),
    ('hip fracture', 'S72.009A', 'Fracture of unspecified part of neck of unspecified femur, initial encounter for closed fracture'),
    ('knee osteoarthritis, preoperative evaluation', 'M17.9', 'Osteoarthritis of knee, unspecified'),
    ('ankle sprain', 'S93.401A', 'Sprain of unspecified ligament of right ankle, initial encounter'),
    ('wrist sprain', 'S63.509A', 'Unspecified sprain of unspecified wrist, initial encounter'),
    ('anterior shoulder dislocation', 'S43.006A', 'Unspecified dislocation of unspecified shoulder joint, initial encounter'),
    ('pain after hip arthroplasty', 'T84.84XA', 'Pain due to internal orthopedic prosthetic devices, implants and grafts, initial encounter'),
    ('prosthetic joint infection (knee)', 'T84.53XA', 'Infection and inflammatory reaction due to internal right knee prosthesis, initial encounter'),
    ('acute monoarthritis (septic arthritis vs crystal arthropathy)', 'M13.10', 'Monoarthritis, not elsewhere classified, unspecified site'),
    ('lumbar disc herniation with radiculopathy', 'M51.26', 'Other intervertebral disc displacement, lumbar region'),
    ('rib fractures after trauma', 'S22.39XA', 'Fracture of one rib, unspecified side, initial encounter for closed fracture'),
    ('inguinal hernia', 'K40.90', 'Unilateral inguinal hernia, without obstruction or gangrene, not specified as recurrent'),
    ('acute cholecystitis', 'K81.0', 'Acute cholecystitis')
$function$;

COMMENT ON FUNCTION public.principal_dx_names() IS
  'Documented diagnosis name and its ICD-10-CM code. Mirrors DIAGNOSIS_CODES in src/lib/principal-diagnosis.ts.';

CREATE OR REPLACE FUNCTION public.principal_dx_symptoms()
 RETURNS TABLE(ord int, pattern text, code text, display text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  VALUES
    (1, '\yfaint|syncop|passed out|black(ed|ing) out', 'R55', 'Syncope and collapse'),
    (2, 'unresponsive|altered mental', 'R41.82', 'Altered mental status, unspecified'),
    (3, 'drows|somnolen', 'R40.0', 'Somnolence'),
    (4, 'slurred speech', 'R47.81', 'Slurred speech'),
    (5, 'facial (droop|weakness)', 'R29.810', 'Facial weakness'),
    (6, 'cough(ing|ed)? up blood|hemoptysis', 'R04.2', 'Hemoptysis'),
    (7, 'pain when breathing|pleuritic', 'R07.1', 'Chest pain on breathing'),
    (8, 'chest (pain|pressure|tightness|discomfort)|angina', 'R07.9', 'Chest pain, unspecified'),
    (9, 'oxygen levels? drop|hypox', 'R09.02', 'Hypoxemia'),
    (10, 'short(ness)? of breath|gasping', 'R06.02', 'Shortness of breath'),
    (11, 'wheez', 'R06.2', 'Wheezing'),
    (12, 'dyspnea|breathless|trouble breathing|difficulty breathing|asthma attack', 'R06.00', 'Dyspnea, unspecified'),
    (13, 'rectal bleeding', 'K62.5', 'Hemorrhage of anus and rectum'),
    (14, 'vomiting blood|hematemesis', 'K92.0', 'Hematemesis'),
    (15, '(abdominal|abdomen|belly|stomach) pain|gallbladder', 'R10.9', 'Unspecified abdominal pain'),
    (16, '\ygroin\y', 'R10.30', 'Lower abdominal pain, unspecified'),
    (17, 'burning with urination|painful urination|dysuria', 'R30.0', 'Dysuria'),
    (18, 'flank pain', 'R10.9', 'Unspecified abdominal pain'),
    (19, 'fever|febrile|high temperature|pyrexia', 'R50.9', 'Fever, unspecified'),
    (20, 'low blood pressure|hypotensi', 'I95.9', 'Hypotension, unspecified'),
    (21, 'high blood sugar|hyperglyc', 'R73.9', 'Hyperglycemia, unspecified'),
    (22, 'nausea.*vomit|vomit.*nausea', 'R11.2', 'Nausea with vomiting, unspecified'),
    (23, 'vomit', 'R11.10', 'Vomiting, unspecified'),
    (24, 'nausea', 'R11.0', 'Nausea'),
    (25, 'diarrhea', 'R19.7', 'Diarrhea, unspecified'),
    (26, '\yhives\y|urticaria', 'L50.9', 'Urticaria, unspecified'),
    (27, 'allergic reaction', 'T78.40XA', 'Allergy, unspecified, initial encounter'),
    (28, 'palpitation|racing heart|heart pounding', 'R00.2', 'Palpitations'),
    (29, 'irregular heartbeat|heart rate fluctuat', 'R00.9', 'Unspecified abnormalities of heart beat'),
    (30, 'back pain|slipped disc|lumbar', 'M54.50', 'Low back pain, unspecified'),
    (31, '(broke|sprain|fractur|injur|twist).*\ywrist|\ywrist (fractur|injur|sprain)', 'S69.90XA', 'Unspecified injury of unspecified wrist, hand and finger(s), initial encounter'),
    (32, '\yhip (fractur|injur)|(broke|injur).*\yhip\y', 'S79.919A', 'Unspecified injury of unspecified hip, initial encounter'),
    (33, 'shoulder (dislocat|injur|fractur)|(dislocat|injur|broke).*\yshoulder', 'S49.90XA', 'Unspecified injury of shoulder and upper arm, unspecified arm, initial encounter'),
    (34, '(twist|sprain|broke|injur).*\yankle|\yankle (fractur|injur|sprain)', 'S99.919A', 'Unspecified injury of unspecified ankle, initial encounter'),
    (35, 'broken ribs?|\yrib (fractur|injur)', 'S29.9XXA', 'Unspecified injury of thorax, initial encounter'),
    (36, 'knee pain', 'M25.569', 'Pain in unspecified knee'),
    (37, 'joint pain|painful.*joint', 'M25.50', 'Pain in unspecified joint'),
    (38, 'bone pain', 'M89.8X9', 'Other specified disorders of bone, unspecified site'),
    (39, '(lump|mass).*\ybreast|breast (lump|mass)', 'N63.0', 'Unspecified lump in unspecified breast'),
    (40, '(lump|mass).*\yneck|neck (lump|mass)', 'R22.1', 'Localized swelling, mass and lump, neck'),
    (41, 'mouth sores?', 'K13.79', 'Other lesions of oral mucosa'),
    (42, 'redness', 'L53.9', 'Erythematous condition, unspecified'),
    (43, 'dehydrat', 'E86.0', 'Dehydration'),
    (44, 'headache|migraine', 'R51.9', 'Headache, unspecified'),
    (45, 'weakness', 'R53.1', 'Weakness'),
    (46, 'confus', 'R41.0', 'Disorientation, unspecified'),
    (47, 'dizz|lightheaded', 'R42', 'Dizziness and giddiness'),
    (48, 'leg swelling|swollen legs?', 'R60.0', 'Localized edema'),
    (49, 'cough', 'R05.9', 'Cough, unspecified'),
    (50, '\yfell\y|\yfall\y|injur|trauma|laceration|accident|fractur', 'T14.90XA', 'Injury, unspecified, initial encounter'),
    (51, 'fatigue|tired|exhaust', 'R53.83', 'Other fatigue'),
    (52, 'chills', 'R68.83', 'Chills (without fever)'),
    (53, '\ypain', 'R52', 'Pain, unspecified')
$function$;

COMMENT ON FUNCTION public.principal_dx_symptoms() IS
  'Complaint wording and its symptom code; the lowest ord that matches wins. Mirrors COMPLAINT_SYMPTOMS in src/lib/principal-diagnosis.ts.';

CREATE OR REPLACE FUNCTION public.principal_diagnosis(p_mrn text)
 RETURNS TABLE(code text, display text, source text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH pt AS (
    SELECT lower(regexp_replace(btrim(COALESCE(p.diagnosis, '')), '\s+', ' ', 'g')) AS dx,
           p.diagnosis,
           lower(regexp_replace(public.presenting_complaint(p.chief_complaint), '\s+', ' ', 'g')) AS complaint,
           public.icd10_billable(p.icd10_codes[1]) AS coded
      FROM patients p
     WHERE p.mrn = p_mrn
     LIMIT 1
  ), cond AS (
    SELECT x.code, x.icd10_display, x.encounter,
           -- Symptom, pain-only and unspecified-injury codes give way to anything more specific.
           x.code ~ '^(R|M25\.5|M54|M79\.6|T14\.9|T78\.40)' AS nonspecific,
           row_number() OVER (ORDER BY x.onset_date NULLS LAST, x.created_at, x.id) AS ord
      FROM (SELECT public.icd10_billable(c.icd10_code) AS code, c.icd10_display, c.onset_date, c.created_at, c.id,
                   lower(btrim(COALESCE(c.category, ''))) = 'encounter-diagnosis' AS encounter
              FROM conditions c
             WHERE c.mrn = p_mrn
               AND lower(COALESCE(NULLIF(btrim(c.clinical_status), ''), 'active')) = 'active') x
  ), candidate AS (
    SELECT 1 AS rank, 0::bigint AS ord, n.code, n.display AS fallback, 'diagnosis' AS source
      FROM pt JOIN principal_dx_names() n ON n.name = pt.dx
    UNION ALL
    SELECT 2, 0, pt.coded, pt.diagnosis, 'diagnosis' FROM pt
    UNION ALL
    SELECT 3, ord, cond.code, icd10_display, 'condition' FROM cond WHERE encounter AND NOT nonspecific
    UNION ALL
    SELECT 4, s.ord, s.code, s.display, 'complaint' FROM pt JOIN principal_dx_symptoms() s ON pt.complaint ~ s.pattern
    UNION ALL
    SELECT 5, ord, cond.code, icd10_display, 'symptom' FROM cond WHERE encounter
    UNION ALL
    SELECT 6, ord, cond.code, icd10_display, 'chronic' FROM cond
    UNION ALL
    SELECT 7, 0, 'R69', 'Illness, unspecified', 'unspecified'
  ), best AS (
    -- Never principal: R69 before the last resort, R65 (sequenced after the infection), external causes V00-Y99.
    SELECT c.* FROM candidate c
     WHERE c.code IS NOT NULL AND (c.rank = 7 OR c.code !~ '^(R69|R65|[V-Y])')
     ORDER BY c.rank, c.ord
     LIMIT 1
  )
  SELECT b.code,
         COALESCE((SELECT n.display FROM principal_dx_names() n WHERE n.code = b.code LIMIT 1),
                  (SELECT s.display FROM principal_dx_symptoms() s WHERE s.code = b.code LIMIT 1),
                  NULLIF(btrim(b.fallback), ''), b.code),
         b.source
    FROM best b
$function$;

COMMENT ON FUNCTION public.principal_diagnosis(text) IS
  'Principal ICD-10-CM diagnosis for a chart. Mirrors principalDiagnosis() in src/lib/principal-diagnosis.ts.';

REVOKE ALL ON FUNCTION public.principal_diagnosis(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.principal_diagnosis(text) TO service_role;

WITH target AS (
  SELECT i.id, i.primary_diagnosis_display AS old_display, d.code, d.display
    FROM public.fhir_invoices i
    CROSS JOIN LATERAL public.principal_diagnosis(i.mrn) d
   WHERE i.primary_diagnosis_icd10 = 'R69'
     AND i.status IN ('draft', 'issued')
     AND i.paid_at IS NULL
     AND d.code <> 'R69'
), changed AS (
  UPDATE public.fhir_invoices i
     SET primary_diagnosis_icd10 = t.code, primary_diagnosis_display = t.display
    FROM target t
   WHERE i.id = t.id
     AND i.primary_diagnosis_icd10 = 'R69'
     AND i.status IN ('draft', 'issued')
     AND i.paid_at IS NULL
  RETURNING i.id, t.old_display, t.code, t.display
)
INSERT INTO public.data_fix_log (table_name, row_key, column_name, old_value, new_value, reason)
SELECT 'fhir_invoices', c.id::text, v.column_name, v.old_value, v.new_value, '[r69-principal-diagnosis-2026-12-22]'
  FROM changed c
  CROSS JOIN LATERAL (VALUES
    ('primary_diagnosis_icd10', 'R69', c.code),
    ('primary_diagnosis_display', c.old_display, c.display)) v(column_name, old_value, new_value);
