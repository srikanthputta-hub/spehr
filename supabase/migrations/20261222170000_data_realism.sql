-- Data realism: coherent synthetic identities, histories, labels, reference ranges and diagnosis codes.
--
-- 1. Helpers that build a synthetic person: the first name matches the sex, no full name is repeated in a facility,
--    the date of birth is spread over the year and agrees with the age, and the history fits the age and conditions.
--    src/lib/synthetic-person.ts follows the same rules for the Admit form.
-- 2. The three automatic admission functions use them. Bodies are the live definitions with only those lines changed.
--    A recalled patient is admitted under the problem itself, not "Post-discharge follow-up for ...".
-- 3. generate_admission_workup() judges hemoglobin against the range for the patient's sex.
-- 4. Non-billable ICD-10-CM headers (M54.5, M25.5, E10.1, W19 ...) are replaced in the dictionary, in conditions and
--    on admitted patients. Replaced dictionary rows move to medical_terminology_quarantine.
-- 5. Admitted patients whose date of birth is exactly "admission day minus age" get a birthday spread over the year.
--    The shift is 1 to 344 days, so age is unchanged; the WHERE clause checks it for every row. Names and sex of
--    existing patients are not touched.
--
-- Safe to run more than once. Every data change is logged in data_fix_log with reason '[data-realism-2026-12-22]'.

BEGIN;

-- 1. Helpers -----------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.presenting_complaint(p_complaint text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $function$
  SELECT btrim(regexp_replace(COALESCE(p_complaint, ''),
    '^\s*(post-discharge (follow-up for|[^:]*follow-up within [0-9]+ days:)\s+(?!recent admission))+', '', 'i'))
$function$;

CREATE OR REPLACE FUNCTION public.ghost_first_names(p_sex text)
 RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $function$
  SELECT CASE lower(p_sex)
    WHEN 'male' THEN ARRAY['James','Robert','John','Michael','William','David','Richard','Joseph','Thomas','Charles','Daniel','Matthew','Anthony','Mark','Steven','Paul','Andrew','Kenneth','George','Edward','Carlos','Luis','Ahmed','Wei','Raj','Samuel','Victor','Henry','Omar','Frank']
    WHEN 'female' THEN ARRAY['Mary','Patricia','Linda','Barbara','Elizabeth','Jennifer','Susan','Margaret','Karen','Nancy','Sarah','Lisa','Sandra','Ashley','Emily','Donna','Carol','Ruth','Maria','Helen','Ana','Rosa','Fatima','Mei','Priya','Grace','Olivia','Alice','Leila','Julia']
    ELSE ARRAY['James','Robert','John','Michael','William','David','Richard','Joseph','Thomas','Charles','Daniel','Matthew','Anthony','Mark','Steven','Paul','Andrew','Kenneth','George','Edward','Carlos','Luis','Ahmed','Wei','Raj','Samuel','Victor','Henry','Omar','Frank'] ||
      ARRAY['Mary','Patricia','Linda','Barbara','Elizabeth','Jennifer','Susan','Margaret','Karen','Nancy','Sarah','Lisa','Sandra','Ashley','Emily','Donna','Carol','Ruth','Maria','Helen','Ana','Rosa','Fatima','Mei','Priya','Grace','Olivia','Alice','Leila','Julia'] END
$function$;

CREATE OR REPLACE FUNCTION public.ghost_sex_for_name(p_first text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $function$
  SELECT CASE WHEN initcap(p_first) = ANY (public.ghost_first_names('male')) THEN 'male'
              WHEN initcap(p_first) = ANY (public.ghost_first_names('female')) THEN 'female' END
$function$;

-- A random first name for the sex (any sex when null), never p_not.
CREATE OR REPLACE FUNCTION public.ghost_first_name(p_sex text, p_not text DEFAULT NULL)
 RETURNS text LANGUAGE sql VOLATILE SET search_path TO 'public'
AS $function$
  SELECT n FROM unnest(public.ghost_first_names(p_sex)) n
   WHERE n IS DISTINCT FROM p_not ORDER BY random() LIMIT 1
$function$;

-- A first name for the sex and a last name whose combination no patient of the facility has.
CREATE OR REPLACE FUNCTION public.ghost_identity(p_sex text, p_facility text, OUT first_name text, OUT last_name text)
 LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT f, l
    FROM unnest(public.ghost_first_names(p_sex)) f
   CROSS JOIN unnest(ARRAY['Smith','Johnson','Williams','Brown','Jones','Garcia','Miller','Davis','Rodriguez','Martinez','Hernandez','Lopez','Wilson','Anderson','Thomas','Taylor','Moore','Jackson','Martin','Lee','Perez','Thompson','White','Harris','Sanchez','Clark','Ramirez','Lewis','Robinson','Walker','Young','Allen','King','Wright','Scott','Torres','Nguyen','Hill','Flores','Green','Adams','Nelson','Baker','Hall','Rivera','Campbell','Mitchell','Carter','Roberts','Patel','Kim','Chen','Khan','Singh','Murphy','Bailey','Cooper','Reed','Kelly','Howard']) l
   ORDER BY EXISTS (SELECT 1 FROM public.patients p
                     WHERE p.facility_name = p_facility AND p.first_name = f AND p.last_name = l), random()
   LIMIT 1
$function$;

-- A date of birth that gives exactly p_age today: the birthday was 1 to 344 days ago.
CREATE OR REPLACE FUNCTION public.ghost_dob(p_age int)
 RETURNS date LANGUAGE sql VOLATILE SET search_path TO 'public'
AS $function$
  SELECT (CURRENT_DATE - make_interval(years => p_age))::date - (1 + floor(random() * 344))::int
$function$;

-- Drops chronic conditions (ghost_conditions keys or their names) that are not plausible at the age.
CREATE OR REPLACE FUNCTION public.ghost_plausible_conditions(p_conditions text[], p_age int)
 RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $function$
  SELECT COALESCE(array_agg(c ORDER BY ord), ARRAY[]::text[])
    FROM unnest(p_conditions) WITH ORDINALITY AS u(c, ord)
   WHERE p_age >= CASE
     WHEN lower(c) IN ('osteoporosis') THEN 50
     WHEN lower(c) IN ('cad','hf','copd','afib','oa_knee','coronary artery disease','heart failure','atrial fibrillation') THEN 45
     WHEN lower(c) IN ('ckd','chronic kidney disease') THEN 40
     WHEN lower(c) IN ('htn','hld','t2dm','hypertension','hyperlipidemia','type 2 diabetes') THEN 30
     ELSE 0 END
$function$;

-- History and social details that fit the age, the conditions and the presenting complaint.
CREATE OR REPLACE FUNCTION public.ghost_history(p_age int, p_chronic text[], p_complaint text,
  OUT surgery text, OUT hospitalization text, OUT family text, OUT occupation text, OUT insurer text,
  OUT relationship text)
 LANGUAGE plpgsql VOLATILE SET search_path TO 'public'
AS $function$
DECLARE
  y  int := extract(year FROM CURRENT_DATE)::int;
  cc text := lower(COALESCE(p_complaint, ''));
  cad boolean := COALESCE(p_chronic && ARRAY['cad','Coronary Artery Disease'], false);
  htn boolean := COALESCE(p_chronic && ARRAY['htn','Hypertension'], false);
  lung boolean := COALESCE(p_chronic && ARRAY['copd','COPD','asthma','Asthma'], false);
  dm  boolean := COALESCE(p_chronic && ARRAY['t2dm','Type 2 Diabetes'], false);
  opts text[];
BEGIN
  IF cc LIKE '%after hip replacement%' THEN
    opts := ARRAY['Total hip replacement ' || (y - 1)];
  ELSIF (cc LIKE '%around a knee%' OR cc LIKE '%knee replacement%') AND cc NOT LIKE '%needs replacement%' THEN
    opts := ARRAY['Total knee replacement ' || (y - 1)];
  ELSIF cc LIKE '%after bypass%' THEN
    opts := ARRAY['Coronary artery bypass graft ' || y];
  ELSIF cc LIKE '%after a stent%' THEN
    opts := ARRAY['Coronary stent ' || (y - 1)];
  ELSE
    -- Never the operation the patient is presenting for.
    opts := ARRAY['None reported'];
    IF cc !~ 'append|abdom' THEN opts := opts || ('Appendectomy ' || (y - LEAST(12, p_age - 12))); END IF;
    IF p_age >= 35 AND cc !~ 'gallbladder|abdom' THEN opts := opts || ('Cholecystectomy ' || (y - 6)); END IF;
    IF p_age >= 55 AND cad THEN opts := opts || ('Coronary artery bypass graft ' || (y - 5)); END IF;
    IF p_age >= 60 AND cc !~ 'hip' THEN opts := opts || ('Total hip replacement ' || (y - 4)); END IF;
  END IF;
  surgery := opts[1 + floor(random() * array_length(opts, 1))::int];

  opts := ARRAY['No prior admissions'];
  IF p_age >= 50 OR lung THEN opts := opts || ('Admitted ' || (y - 3) || ' for pneumonia, 4 day stay'); END IF;
  IF p_age >= 40 AND (cad OR htn) THEN
    opts := opts || ('ED visit ' || (y - 2) || ' for chest pain, myocardial infarction excluded');
  END IF;
  IF dm THEN opts := opts || ('Admitted ' || (y - 4) || ' for hyperglycemia, 2 day stay'); END IF;
  hospitalization := opts[1 + floor(random() * array_length(opts, 1))::int];

  opts := CASE WHEN p_age < 40 THEN ARRAY[
      'Father living, hypertension. Mother living, well',
      'Mother living, type 2 diabetes. Father living, well',
      'Parents and siblings living and well']
    ELSE ARRAY[
      'Father died at 68 of myocardial infarction. Mother had hypertension',
      'Mother had breast cancer. Father had type 2 diabetes',
      'Sibling had a stroke at 55',
      'No known hereditary disease in parents or siblings'] END;
  family := opts[1 + floor(random() * array_length(opts, 1))::int];

  opts := ARRAY['Teacher','Construction Worker','Software Engineer','Nurse','Driver','Accountant','Chef','Electrician','Sales Manager','Farmer','Mechanic'];
  occupation := CASE WHEN p_age >= 67 THEN 'Retired' ELSE opts[1 + floor(random() * array_length(opts, 1))::int] END;

  opts := ARRAY['Blue Cross Blue Shield','Aetna','UnitedHealthcare','Cigna','Humana','Kaiser Permanente','Medicaid'];
  insurer := CASE WHEN p_age >= 65 THEN 'Medicare' ELSE opts[1 + floor(random() * array_length(opts, 1))::int] END;

  opts := CASE WHEN p_age < 40 THEN ARRAY['Spouse','Parent','Sibling'] ELSE ARRAY['Spouse','Child','Sibling'] END;
  relationship := opts[1 + floor(random() * 3)::int];
END $function$;

-- The billable ICD-10-CM code for a code: itself when complete, its replacement when known, otherwise null.
-- Same answers as src/lib/icd10-billable.ts.
CREATE OR REPLACE FUNCTION public.icd10_billable(p_code text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN c = '' THEN NULL
    WHEN c = 'E10' THEN 'E10.9'
    WHEN c = 'E10.1' THEN 'E10.10'
    WHEN c = 'E11' THEN 'E11.9'
    WHEN c = 'E11.0' THEN 'E11.00'
    WHEN c = 'E11.1' THEN 'E11.10'
    WHEN c = 'E13.1' THEN 'E13.10'
    WHEN c = 'I26.0' THEN 'I26.09'
    WHEN c = 'I26.9' THEN 'I26.99'
    WHEN c = 'I71.4' THEN 'I71.40'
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
    WHEN c = 'K80.0' THEN 'K80.00'
    WHEN c = 'K56.6' THEN 'K56.609'
    WHEN c = 'M25.5' THEN 'M25.50'
    WHEN c = 'M54.5' THEN 'M54.50'
    WHEN c = 'M84.35' THEN 'M84.359A'
    WHEN c = 'M84.359' THEN 'M84.359A'
    WHEN c = 'R05' THEN 'R05.9'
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
    WHEN c = 'W19' THEN 'W19.XXXA'
    WHEN c ~ '^(S[0-9][0-9]|T[0-24-7][0-9]|T3[3-9]|T8[0-58]|[WX][0-9][0-9]|Y[0-3][0-9]|M80|M84\.[3-6])' AND length(replace(c, '.', '')) < 7 THEN NULL
    ELSE c END
  FROM (SELECT upper(btrim(COALESCE(p_code, ''))) AS c) x
$function$;

REVOKE ALL ON FUNCTION public.ghost_first_name(text, text), public.ghost_identity(text, text), public.ghost_dob(int),
  public.ghost_history(int, text[], text) FROM PUBLIC, anon, authenticated;

-- 2. Automatic admissions ----------------------------------------------------------------------------------------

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
    env_pool TEXT[] := ARRAY['Latex','Iodine','Contrast Dye','Peanuts','Tree Nuts','Shellfish','Pollen','Bee Sting'];
    drug_allergies_pool TEXT[] := ARRAY['Penicillin','Sulfa','Codeine','Morphine','Cefazolin'];
    reactions_pool TEXT[] := ARRAY['Hives','Rash','Anaphylaxis','Nausea','Swelling'];
    streets TEXT[] := ARRAY['Oak St','Maple Ave','Cedar Ln','Pine Rd','Elm Ct','Birch Way','Sunset Blvd','Lakeview Dr'];
    cities TEXT[] := ARRAY['Springfield','Riverton','Lakewood','Fairview','Madison','Georgetown','Salem','Bristol'];
    pcps TEXT[] := ARRAY['Dr. Alan Reyes, MD','Dr. Priya Shah, DO','Dr. Marcus Lee, MD','Dr. Elena Park, MD','Dr. James O''Connor, MD'];
    aggravating_pool TEXT[] := ARRAY['Exertion','Movement','Deep breathing','Eating','Lying flat'];
    alleviating_pool TEXT[] := ARRAY['Rest','Nitroglycerin','Antacids','Sitting upright','NSAIDs'];
    hist RECORD;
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
        new_complaint := tpl.complaint;
        new_age := tpl.min_age + floor(random() * (tpl.max_age - tpl.min_age + 1))::int;
        new_gender := COALESCE(tpl.sex, CASE WHEN random() < 0.5 THEN 'male' ELSE 'female' END);
        new_dob := public.ghost_dob(new_age);
        SELECT g.first_name, g.last_name INTO new_first, new_last
          FROM public.ghost_identity(new_gender, selected_facility) g;
        room_label := NULL;

        hpi_loc := tpl.hpi_location;
        picked_chronic := public.ghost_plausible_conditions(tpl.chronic, new_age);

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

        SELECT * INTO hist FROM public.ghost_history(new_age, picked_chronic, new_complaint);
        em_first := public.ghost_first_name(NULL, new_first);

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
          hist.occupation,
          (100 + floor(random()*9900))::text || ' ' || streets[1 + floor(random()*array_length(streets,1))::int] || ', ' || cities[1 + floor(random()*array_length(cities,1))::int],
          '(' || (200 + floor(random()*799))::text || ') ' || (200 + floor(random()*799))::text || '-' || (1000 + floor(random()*8999))::text,
          em_first || ' ' || new_last,
          hist.relationship,
          '(' || (200 + floor(random()*799))::text || ') ' || (200 + floor(random()*799))::text || '-' || (1000 + floor(random()*8999))::text,
          hist.insurer,
          'POL-' || (100000 + floor(random()*899999))::text, 'Self',
          public.facility_pcp(selected_facility),
          (1 + floor(random()*12))::text || ' hours ago',
          hpi_loc, hpi_dur, hpi_char,
          aggravating_pool[1 + floor(random()*array_length(aggravating_pool,1))::int],
          alleviating_pool[1 + floor(random()*array_length(alleviating_pool,1))::int],
          (5 + floor(random()*5))::int,
          picked_pmh,
          hist.surgery,
          hist.hospitalization,
          hist.family,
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

        ordering_doc := public.facility_attending(selected_facility);

        FOR cond IN
            SELECT * FROM public.ghost_conditions
             WHERE key = ANY(picked_chronic) AND med_name IS NOT NULL
             ORDER BY sort_order
        LOOP
            PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
              cond.med_classes, cond.med_name, cond.med_dose, cond.med_route, cond.med_freq, cond.med_rxcui);
        END LOOP;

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

CREATE OR REPLACE FUNCTION public.auto_admit_ghost_patient_legacy()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    i INT; batch_n INT;
    selected_facility TEXT; room_label TEXT;
    new_mrn TEXT; new_first TEXT; new_last TEXT; new_complaint TEXT;
    new_age INT; new_gender TEXT; new_dob DATE;
    cc_lower TEXT;
    chronic_pool TEXT[]; picked_chronic TEXT[]; picked_meds TEXT;
    hpi_loc TEXT; hpi_char TEXT; hpi_dur TEXT;
    env_pool TEXT[] := ARRAY['Latex','Iodine','Contrast Dye','Peanuts','Tree Nuts','Shellfish','Pollen','Bee Sting'];
    drug_allergies_pool TEXT[] := ARRAY['Penicillin','Sulfa','Codeine','Morphine','Cefazolin'];
    reactions_pool TEXT[] := ARRAY['Hives','Rash','Anaphylaxis','Nausea','Swelling'];
    streets TEXT[] := ARRAY['Oak St','Maple Ave','Cedar Ln','Pine Rd','Elm Ct','Birch Way','Sunset Blvd','Lakeview Dr'];
    cities TEXT[] := ARRAY['Springfield','Riverton','Lakewood','Fairview','Madison','Georgetown','Salem','Bristol'];
    pcps TEXT[] := ARRAY['Dr. Alan Reyes, MD','Dr. Priya Shah, DO','Dr. Marcus Lee, MD','Dr. Elena Park, MD','Dr. James O''Connor, MD'];
    aggravating_pool TEXT[] := ARRAY['Exertion','Movement','Deep breathing','Eating','Lying flat'];
    alleviating_pool TEXT[] := ARRAY['Rest','Nitroglycerin','Antacids','Sitting upright','NSAIDs'];
    complaints TEXT[] := ARRAY[
      'Severe chest pain for the last two hours','Shortness of breath since yesterday evening',
      'Sudden onset right-sided weakness','Severe abdominal pain, started this morning',
      'Persistent fever and productive cough for 4 days','Crushing substernal chest pressure radiating to left arm',
      'Worsening dyspnea on exertion over the past week','Acute onset slurred speech and facial droop',
      'Sharp lower back pain after a fall this afternoon','High-grade fever with chills and confusion since last night'
    ];
    facilities TEXT[] := ARRAY['Memorial Hospital','St. Jude Medical Center','City General Infirmary','County Health Pavilion','Srik Health Clinic'];
    hist RECORD;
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
        selected_facility := facilities[1 + floor(random() * array_length(facilities, 1))::int];
        new_mrn := public.gen_ghost_mrn();
        new_complaint := complaints[1 + floor(random() * array_length(complaints, 1))::int];
        new_age := 18 + floor(random() * 72)::int;
        new_gender := CASE WHEN random() < 0.5 THEN 'male' ELSE 'female' END;
        new_dob := public.ghost_dob(new_age);
        SELECT g.first_name, g.last_name INTO new_first, new_last
          FROM public.ghost_identity(new_gender, selected_facility) g;
        room_label := NULL;
        cc_lower := lower(new_complaint);

        IF cc_lower LIKE '%chest%' THEN
            hpi_loc := 'Substernal, radiates to left arm'; chronic_pool := ARRAY['Hypertension','Coronary Artery Disease','Hyperlipidemia'];
        ELSIF cc_lower LIKE '%abdom%' THEN
            hpi_loc := 'Right lower quadrant'; chronic_pool := ARRAY['GERD','Type 2 Diabetes'];
        ELSIF cc_lower LIKE '%breath%' OR cc_lower LIKE '%dyspnea%' OR cc_lower LIKE '%cough%' THEN
            hpi_loc := 'Diffuse, worse on exertion'; chronic_pool := ARRAY['COPD','Hypertension'];
        ELSIF cc_lower LIKE '%weakness%' OR cc_lower LIKE '%speech%' OR cc_lower LIKE '%droop%' THEN
            hpi_loc := 'Right upper and lower extremity'; chronic_pool := ARRAY['Hypertension','Atrial Fibrillation'];
        ELSE
            hpi_loc := 'Generalized'; chronic_pool := ARRAY['Hypertension','Hyperlipidemia'];
        END IF;

        hpi_char := (ARRAY['Sharp','Dull','Throbbing','Burning','Crushing','Aching','Stabbing','Pressure'])[1 + floor(random()*8)::int]
                    || ', ' || (ARRAY['Sharp','Dull','Throbbing','Burning','Crushing','Aching','Stabbing','Pressure'])[1 + floor(random()*8)::int];
        hpi_dur := (ARRAY['Constant','Intermittent','Episodic','Progressive'])[1 + floor(random()*4)::int];

        picked_chronic := public.ghost_plausible_conditions(chronic_pool, new_age);
        picked_meds := CASE WHEN 'Hypertension' = ANY(picked_chronic) THEN 'Lisinopril 10 mg PO Daily' ELSE 'Multivitamin 1 tab PO Daily' END;
        IF 'Type 2 Diabetes' = ANY(picked_chronic) THEN picked_meds := picked_meds || '; Metformin 500 mg PO BID'; END IF;
        IF 'Hyperlipidemia' = ANY(picked_chronic) THEN picked_meds := picked_meds || '; Atorvastatin 40 mg PO QHS'; END IF;
        IF 'Coronary Artery Disease' = ANY(picked_chronic) THEN picked_meds := picked_meds || '; Aspirin 81 mg PO Daily'; END IF;
        IF 'Atrial Fibrillation' = ANY(picked_chronic) THEN picked_meds := picked_meds || '; Apixaban 5 mg PO BID'; END IF;
        IF 'GERD' = ANY(picked_chronic) THEN picked_meds := picked_meds || '; Omeprazole 20 mg PO Daily'; END IF;

        SELECT * INTO hist FROM public.ghost_history(new_age, picked_chronic, new_complaint);
        em_first := public.ghost_first_name(NULL, new_first);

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
          hist.occupation,
          (100 + floor(random()*9900))::text || ' ' || streets[1 + floor(random()*array_length(streets,1))::int] || ', ' || cities[1 + floor(random()*array_length(cities,1))::int],
          '(' || (200 + floor(random()*799))::text || ') ' || (200 + floor(random()*799))::text || '-' || (1000 + floor(random()*8999))::text,
          em_first || ' ' || new_last,
          hist.relationship,
          '(' || (200 + floor(random()*799))::text || ') ' || (200 + floor(random()*799))::text || '-' || (1000 + floor(random()*8999))::text,
          hist.insurer,
          'POL-' || (100000 + floor(random()*899999))::text, 'Self',
          pcps[1 + floor(random()*array_length(pcps,1))::int],
          (1 + floor(random()*12))::text || ' hours ago',
          hpi_loc, hpi_dur, hpi_char,
          aggravating_pool[1 + floor(random()*array_length(aggravating_pool,1))::int],
          alleviating_pool[1 + floor(random()*array_length(alleviating_pool,1))::int],
          (5 + floor(random()*5))::int,
          COALESCE(NULLIF(array_to_string(picked_chronic, ', '), ''), 'None reported'),
          hist.surgery,
          hist.hospitalization,
          hist.family,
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

        IF 'Hypertension' = ANY(picked_chronic) THEN
            PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
              ARRAY['ACE Inhibitor','ARB','Beta Blocker','Calcium Channel Blocker','Diuretic'],
              'Lisinopril','10 mg','PO','Daily','29046');
        END IF;
        IF 'Type 2 Diabetes' = ANY(picked_chronic) THEN
            PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
              ARRAY['Antidiabetic','Insulin'],
              'Metformin','500 mg','PO','BID','6809');
        END IF;
        IF 'Hyperlipidemia' = ANY(picked_chronic) THEN
            PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
              ARRAY['Statin'],
              'Atorvastatin','40 mg','PO','QHS','83367');
        END IF;
        IF 'Coronary Artery Disease' = ANY(picked_chronic) THEN
            PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
              ARRAY['Antiplatelet'],
              'Aspirin','81 mg','PO','Daily','1191');
        END IF;
        IF 'Atrial Fibrillation' = ANY(picked_chronic) THEN
            PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
              ARRAY['Anticoagulant'],
              'Apixaban','5 mg','PO','BID','1364430');
        END IF;
        IF 'GERD' = ANY(picked_chronic) THEN
            PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
              ARRAY['Proton Pump Inhibitor'],
              'Omeprazole','20 mg','PO','Daily','7646');
        END IF;

        -- Population-health completeness: record picked chronic conditions
        -- as coded problem-list entries so they sync to Medblocks as Condition
        -- resources and appear in the patient problem list / analytics.
        INSERT INTO public.conditions (
            mrn, patient_name, display_text, category, clinical_status,
            verification_status, onset_date, snomed_code, snomed_display,
            icd10_code, icd10_display, coding_source, coded_at, created_by_type
        )
        SELECT inserted_mrn, new_first || ' ' || new_last, c.display_text,
               'problem-list-item', 'active', 'confirmed', now(),
               c.snomed_code, c.snomed_display, c.icd10_code, c.icd10_display,
               'ghost-admission-automation', now(), 'automation'
        FROM (VALUES
            ('Hypertension','38341003','Essential hypertension','I10','Essential (primary) hypertension'),
            ('Type 2 Diabetes','44054006','Type 2 diabetes mellitus','E11.9','Type 2 diabetes mellitus without complications'),
            ('Hyperlipidemia','55822004','Hyperlipidemia','E78.5','Hyperlipidemia, unspecified'),
            ('Coronary Artery Disease','53741008','Coronary arteriosclerosis','I25.10','Atherosclerotic heart disease of native coronary artery without angina pectoris'),
            ('Atrial Fibrillation','49436004','Atrial fibrillation','I48.91','Unspecified atrial fibrillation'),
            ('GERD','235595009','Gastroesophageal reflux disease','K21.9','Gastro-esophageal reflux disease without esophagitis')
        ) AS c(display_text, snomed_code, snomed_display, icd10_code, icd10_display)
        WHERE c.display_text = ANY(picked_chronic);

        IF is_safety_demo THEN
            INSERT INTO public.medication_orders (mrn, patient_mrn, patient_name, drug_name, medication_name, dose, route, frequency, rxnorm_code, rxnorm_display, coding_source, status, ordering_physician, ordered_by, facility_name, created_by_type)
            VALUES (inserted_mrn, inserted_mrn, new_first || ' ' || new_last, demo_med_name, demo_med_name, '500 mg', 'PO', 'TID', demo_med_code, demo_med_name, 'ghost-admission-automation', 'PENDING_VERIFICATION', ordering_doc, ordering_doc, selected_facility, 'automation');
        END IF;
    END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admit_patient_from_appointment(p_appointment_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    appt RECORD;
    selected_facility TEXT;
    room_label TEXT;
    new_mrn TEXT; new_first TEXT; new_last TEXT; new_complaint TEXT;
    new_age INT; new_gender TEXT; new_dob DATE;
    parts TEXT[];
    hpi_loc TEXT; hpi_char TEXT; hpi_dur TEXT;
    picked_chronic TEXT[]; picked_meds TEXT;
    cc_lower TEXT;
    hist RECORD;
    em_first TEXT; drug_allergy_txt TEXT; env_allergy_txt TEXT;
    env_idx1 INT; env_idx2 INT;
    ordering_doc TEXT;
    inserted_mrn TEXT;
    active_census INT;
    census_cap CONSTANT INT := 85;
    env_pool TEXT[] := ARRAY['Latex','Iodine','Contrast Dye','Peanuts','Tree Nuts','Shellfish','Pollen','Bee Sting'];
    drug_allergies_pool TEXT[] := ARRAY['Penicillin','Sulfa','Codeine','Morphine','Cefazolin'];
    reactions_pool TEXT[] := ARRAY['Hives','Rash','Anaphylaxis','Nausea','Swelling'];
    streets TEXT[] := ARRAY['Oak St','Maple Ave','Cedar Ln','Pine Rd','Elm Ct','Birch Way','Sunset Blvd','Lakeview Dr'];
    cities TEXT[] := ARRAY['Springfield','Riverton','Lakewood','Fairview','Madison','Georgetown','Salem','Bristol'];
    pcps TEXT[] := ARRAY['Dr. Alan Reyes, MD','Dr. Priya Shah, DO','Dr. Marcus Lee, MD','Dr. Elena Park, MD','Dr. James O''Connor, MD'];
    aggravating_pool TEXT[] := ARRAY['Exertion','Movement','Deep breathing','Eating','Lying flat'];
    alleviating_pool TEXT[] := ARRAY['Rest','Nitroglycerin','Antacids','Sitting upright','NSAIDs'];
BEGIN
    SELECT * INTO appt FROM public.fhir_appointments WHERE id = p_appointment_id;
    IF NOT FOUND THEN RETURN; END IF;
    IF appt.patient_mrn IS NULL OR btrim(appt.patient_mrn) = '' THEN RETURN; END IF;
    IF appt.status <> 'booked' THEN RETURN; END IF;

    IF EXISTS (SELECT 1 FROM public.patients WHERE mrn = appt.patient_mrn AND lower(status) = 'admitted') THEN
        UPDATE public.fhir_appointments SET status = 'fulfilled', admitted_at = now() WHERE id = p_appointment_id;
        RETURN;
    END IF;

    selected_facility := appt.facility_name;
    IF selected_facility IS NULL OR selected_facility = 'MySPEHR Portal' THEN RETURN; END IF;

    SELECT COUNT(*) INTO active_census FROM public.patients WHERE lower(status) = 'admitted';
    IF active_census >= census_cap THEN RETURN; END IF;

    new_mrn := appt.patient_mrn;

    IF appt.patient_name IS NOT NULL
       AND btrim(appt.patient_name) <> ''
       AND appt.patient_name <> appt.patient_mrn
       AND position(' ' IN btrim(appt.patient_name)) > 0 THEN
        parts := regexp_split_to_array(btrim(appt.patient_name), '\s+');
        new_first := parts[1];
        new_last := array_to_string(parts[2:array_length(parts,1)], ' ');
    ELSE
        new_first := 'MySPEHR';
        new_last := appt.patient_mrn;
    END IF;

    new_complaint := COALESCE(NULLIF(btrim(appt.description), ''), NULLIF(btrim(appt.service_type), ''), 'Scheduled visit');
    -- An inpatient is labelled with the problem being treated; admission_source records that it was a recall.
    new_complaint := public.presenting_complaint(new_complaint);
    new_age := 30 + floor(random() * 50)::int;
    new_gender := COALESCE(public.ghost_sex_for_name(new_first), CASE WHEN random() < 0.5 THEN 'male' ELSE 'female' END);
    new_dob := public.ghost_dob(new_age);
    cc_lower := lower(new_complaint);

    IF cc_lower LIKE '%chest%' THEN
        hpi_loc := 'Substernal, radiates to left arm'; picked_chronic := ARRAY['Hypertension','Hyperlipidemia'];
    ELSIF cc_lower LIKE '%abdom%' THEN
        hpi_loc := 'Right lower quadrant'; picked_chronic := ARRAY['GERD'];
    ELSIF cc_lower LIKE '%breath%' OR cc_lower LIKE '%cough%' THEN
        hpi_loc := 'Diffuse, worse on exertion'; picked_chronic := ARRAY['Hypertension'];
    ELSE
        hpi_loc := 'Generalized'; picked_chronic := ARRAY['Hypertension'];
    END IF;

    hpi_char := (ARRAY['Sharp','Dull','Throbbing','Aching','Pressure'])[1 + floor(random()*5)::int];
    hpi_dur := (ARRAY['Constant','Intermittent','Episodic','Progressive'])[1 + floor(random()*4)::int];

    picked_meds := 'Lisinopril 10 mg PO Daily';
    IF 'Hyperlipidemia' = ANY(picked_chronic) THEN picked_meds := picked_meds || '; Atorvastatin 40 mg PO QHS'; END IF;
    IF 'GERD' = ANY(picked_chronic) THEN picked_meds := picked_meds || '; Omeprazole 20 mg PO Daily'; END IF;

    SELECT * INTO hist FROM public.ghost_history(new_age, picked_chronic, new_complaint);
    em_first := public.ghost_first_name(NULL, new_first);

    drug_allergy_txt := CASE WHEN random() < 0.6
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

    IF room_label IS NULL THEN RETURN; END IF;

    ordering_doc := COALESCE(NULLIF(btrim(appt.practitioner_name), ''),
                             public.facility_pcp(selected_facility));

    IF EXISTS (SELECT 1 FROM public.patients WHERE mrn = appt.patient_mrn) THEN
        UPDATE public.patients
           SET status = 'Admitted',
               facility_name = selected_facility,
               room = room_label,
               admission_time = now(),
               discharge_time = NULL,
               discharge_summary = NULL,
               chief_complaint = new_complaint,
               target_discharge_at = now() + ((120 + floor(random()*61)) || ' minutes')::interval,
               admission_source = CASE WHEN appt.origin = 'recall' THEN 'recall' ELSE 'appointment' END
         WHERE mrn = appt.patient_mrn AND lower(status) <> 'admitted';
        UPDATE public.fhir_appointments SET status = 'fulfilled', admitted_at = now() WHERE id = p_appointment_id;
        RETURN;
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
      family_history, environmental_allergies, allergies, current_medications,
      admission_source
    ) VALUES (
      new_mrn, new_first, new_last, new_first || ' ' || new_last, new_age,
      new_gender, new_dob, new_gender, new_gender, 'Admitted', selected_facility,
      new_complaint, COALESCE(appt.start_time, NOW()), room_label,
      hist.occupation,
      (100 + floor(random()*9900))::text || ' ' || streets[1 + floor(random()*array_length(streets,1))::int] || ', ' || cities[1 + floor(random()*array_length(cities,1))::int],
      '(' || (200 + floor(random()*799))::text || ') ' || (200 + floor(random()*799))::text || '-' || (1000 + floor(random()*8999))::text,
      em_first || ' ' || new_last,
      hist.relationship,
      '(' || (200 + floor(random()*799))::text || ') ' || (200 + floor(random()*799))::text || '-' || (1000 + floor(random()*8999))::text,
      hist.insurer,
      'POL-' || (100000 + floor(random()*899999))::text, 'Self',
      ordering_doc,
      'Scheduled appointment',
      hpi_loc, hpi_dur, hpi_char,
      aggravating_pool[1 + floor(random()*array_length(aggravating_pool,1))::int],
      alleviating_pool[1 + floor(random()*array_length(alleviating_pool,1))::int],
      (3 + floor(random()*6))::int,
      array_to_string(picked_chronic, ', '),
      hist.surgery,
      hist.hospitalization,
      hist.family,
      env_allergy_txt, drug_allergy_txt, picked_meds,
      CASE WHEN appt.origin = 'recall' THEN 'recall' ELSE 'appointment' END
    ) ON CONFLICT (mrn) DO NOTHING
    RETURNING mrn INTO inserted_mrn;

    IF inserted_mrn IS NULL THEN
        UPDATE public.bed_management SET status = 'Available', current_patient_mrn = NULL, status_updated_at = NOW()
         WHERE current_patient_mrn = new_mrn;
        UPDATE public.fhir_appointments SET status = 'fulfilled', admitted_at = now() WHERE id = p_appointment_id;
        RETURN;
    END IF;

    IF drug_allergy_txt LIKE 'Sulfa%' THEN
        INSERT INTO public.allergies (mrn, substance, substance_snomed, reaction, status, coding_source, created_by_type)
        VALUES (inserted_mrn, 'Sulfa', '372788003',
                substring(drug_allergy_txt FROM '\((.*)\)'), 'active', 'appointment-auto-admit', 'automation')
        ON CONFLICT (mrn, substance) DO UPDATE SET substance_snomed = EXCLUDED.substance_snomed, reaction = EXCLUDED.reaction;
    END IF;

    IF 'Hypertension' = ANY(picked_chronic) THEN
        PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
          ARRAY['ACE Inhibitor','ARB','Beta Blocker','Calcium Channel Blocker','Diuretic'],
          'Lisinopril','10 mg','PO','Daily','29046');
    END IF;
    IF 'Hyperlipidemia' = ANY(picked_chronic) THEN
        PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
          ARRAY['Statin'],'Atorvastatin','40 mg','PO','QHS','83367');
    END IF;
    IF 'GERD' = ANY(picked_chronic) THEN
        PERFORM public._ghost_insert_med_from_class(inserted_mrn, new_first || ' ' || new_last, selected_facility, ordering_doc,
          ARRAY['Proton Pump Inhibitor'],'Omeprazole','20 mg','PO','Daily','7646');
    END IF;

    INSERT INTO public.conditions (
        mrn, patient_name, display_text, category, clinical_status,
        verification_status, onset_date, snomed_code, snomed_display,
        icd10_code, icd10_display, coding_source, coded_at, created_by_type
    )
    SELECT inserted_mrn, new_first || ' ' || new_last, c.display_text,
           'problem-list-item', 'active', 'confirmed', now(),
           c.snomed_code, c.snomed_display, c.icd10_code, c.icd10_display,
           'appointment-auto-admit', now(), 'automation'
    FROM (VALUES
        ('Hypertension','38341003','Essential hypertension','I10','Essential (primary) hypertension'),
        ('Hyperlipidemia','55822004','Hyperlipidemia','E78.5','Hyperlipidemia, unspecified'),
        ('GERD','235595009','Gastroesophageal reflux disease','K21.9','Gastro-esophageal reflux disease without esophagitis')
    ) AS c(display_text, snomed_code, snomed_display, icd10_code, icd10_display)
    WHERE c.display_text = ANY(picked_chronic);

    UPDATE public.fhir_appointments SET status = 'fulfilled', admitted_at = now() WHERE id = p_appointment_id;
END;
$function$;

-- 3. Laboratory results --------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.generate_admission_workup()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  n_dept int; n_orders int; n_results int := 0;
  o record; lab jsonb; sex text; v numeric; lo numeric; hi numeric; flag text;
BEGIN
  IF NOT COALESCE((SELECT automation_enabled FROM system_settings WHERE id = 1), true)
     OR NOT pg_try_advisory_xact_lock(hashtext('generate_admission_workup')) THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;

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
       WHERE lower(regexp_replace(btrim(public.presenting_complaint(p.chief_complaint)), '\s+', ' ', 'g')) = ANY (s.complaints)
          OR s.key IN ('department:' || p.dept, 'department:Family Medicine')
       ORDER BY (s.key LIKE 'scenario:%') DESC, (s.key = 'department:' || p.dept) DESC
       LIMIT 1) prof
    CROSS JOIN LATERAL jsonb_array_elements(prof.labs) l
   WHERE NOT EXISTS (SELECT 1 FROM lab_orders x WHERE x.patient_mrn = p.mrn)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n_orders = ROW_COUNT;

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

    -- Hemoglobin is judged against the range for the patient's sex; every other test keeps its profile range.
    IF o.loinc_code = '718-7' THEN
      SELECT lower(COALESCE(NULLIF(p.biological_sex, 'unknown'), p.gender)) INTO sex
        FROM patients p WHERE p.mrn = o.patient_mrn;
      IF sex = 'male' THEN
        lab := lab || '{"lo": 13.5, "hi": 17.5, "ref": "13.5–17.5"}';
      ELSIF sex = 'female' THEN
        lab := lab || '{"lo": 12.0, "hi": 15.5, "ref": "12.0–15.5"}';
      END IF;
    END IF;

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
END $function$;

-- 4. Diagnosis codes -----------------------------------------------------------------------------------------------

INSERT INTO public.medical_terminology (code_system, code, display, category, description, status)
SELECT DISTINCT ON (public.icd10_billable(m.code))
       m.code_system, public.icd10_billable(m.code), m.display, m.category, m.description, m.status
  FROM public.medical_terminology m
 WHERE m.code_system = 'ICD-10' AND m.code NOT LIKE 'LOCAL:%'
   AND public.icd10_billable(m.code) <> m.code
 ORDER BY public.icd10_billable(m.code), m.code
ON CONFLICT (code_system, code) DO NOTHING;

WITH moved AS (
  DELETE FROM public.medical_terminology m
   WHERE m.code_system = 'ICD-10' AND m.code NOT LIKE 'LOCAL:%'
     AND public.icd10_billable(m.code) IS DISTINCT FROM m.code
  RETURNING m.*
), q AS (
  INSERT INTO public.medical_terminology_quarantine
         (id, code_system, code, display, category, description, status, created_at, updated_at, created_by_type,
          author_id, reason)
  SELECT id, code_system, code, display, category, description, status, created_at, updated_at, created_by_type,
         author_id, '[data-realism-2026-12-22] ICD-10-CM header or incomplete code, not billable'
    FROM moved
  ON CONFLICT (id) DO NOTHING
)
INSERT INTO public.data_fix_log (table_name, row_key, column_name, old_value, new_value, reason)
SELECT 'medical_terminology', id::text, 'code', code, public.icd10_billable(code),
       '[data-realism-2026-12-22] non-billable ICD-10-CM code quarantined'
  FROM moved;

WITH old AS (
  SELECT id, icd10_code FROM public.conditions
   WHERE icd10_code IS NOT NULL AND public.icd10_billable(icd10_code) IS DISTINCT FROM icd10_code
     FOR UPDATE
), upd AS (
  UPDATE public.conditions c SET icd10_code = public.icd10_billable(old.icd10_code)
    FROM old WHERE c.id = old.id
  RETURNING c.id, old.icd10_code AS was, c.icd10_code AS now
)
INSERT INTO public.data_fix_log (table_name, row_key, column_name, old_value, new_value, reason)
SELECT 'conditions', id::text, 'icd10_code', was, now, '[data-realism-2026-12-22] non-billable ICD-10-CM code'
  FROM upd;

WITH fixed AS (
  SELECT p.id, p.icd10_codes AS was,
         ARRAY(SELECT b FROM (SELECT public.icd10_billable(c) AS b, min(ord) AS ord
                                FROM unnest(p.icd10_codes) WITH ORDINALITY AS u(c, ord) GROUP BY 1) x
                WHERE b IS NOT NULL ORDER BY ord) AS now
    FROM public.patients p
   WHERE lower(p.status) = 'admitted' AND p.icd10_codes IS NOT NULL
), upd AS (
  UPDATE public.patients p SET icd10_codes = fixed.now
    FROM fixed WHERE p.id = fixed.id AND fixed.now <> fixed.was
  RETURNING p.mrn, fixed.was, fixed.now
)
INSERT INTO public.data_fix_log (table_name, row_key, column_name, old_value, new_value, reason)
SELECT 'patients', mrn, 'icd10_codes', was::text, now::text, '[data-realism-2026-12-22] non-billable ICD-10-CM codes'
  FROM upd;

-- 5. Dates of birth ------------------------------------------------------------------------------------------------
-- Only rows the generator wrote: dob is the creation day (UTC) minus the age. A shifted row no longer matches, so a
-- second run changes nothing. Discharged patients keep the date their signed summaries carry.
WITH cand AS (
  SELECT id, dob AS was, age, dob - (1 + (hashtext(mrn) & 2147483647) % 344) AS now
    FROM public.patients
   WHERE lower(status) = 'admitted' AND age IS NOT NULL
     AND dob = ((created_at AT TIME ZONE 'UTC')::date - make_interval(years => age))::date
), upd AS (
  UPDATE public.patients p SET dob = cand.now
    FROM cand
   WHERE p.id = cand.id AND extract(year FROM age(CURRENT_DATE, cand.now)) = cand.age
  RETURNING p.mrn, cand.was, cand.now
)
INSERT INTO public.data_fix_log (table_name, row_key, column_name, old_value, new_value, reason)
SELECT 'patients', mrn, 'dob', was::text, now::text, '[data-realism-2026-12-22] birthday spread over the year, same age'
  FROM upd;

COMMIT;
