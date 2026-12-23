-- Order safety hardening: fixes for the findings of docs/review/order-safety-review.md (IDs in brackets).
--
--   1. Allergy matching no longer depends on a value set having been published: a built-in list of allergy classes
--      and a same-ingredient match stand behind the value sets, and brands, combinations and code-only orders count. [B1]
--   2. The stroke head-CT rule: brand names, a CT without a report is not a clear CT, "No shift, acute hemorrhage" is a
--      haemorrhage. [M4, M5]
--   3. medication_safety_gate(): an upheld alert of any rule stops the order; a dose on record cannot be rewritten or
--      sent round again; an order without a patient, or with two, is refused; a changed dose is verified again. [M1, M6]
--   4. mar_dose_gate(): the stroke rule, the order's end, the dosing interval and doses without an order. [M2, M3]
--   5. clinical_safety_alerts: a decision is final, signed by a named person with a reason, timed and audited by the
--      database. [B2]
--   6. Cancelled orders: no result is written to them, in any spelling. [M7]
--   7. Critical results a technician entered are on the critical list; only a critical study can be acknowledged. [M8]
--   8. Case-insensitive "one open order" indexes, lookup indexes, the browser's own log lines, table grants. [m]
--
-- Functions marked (live) are the live definitions with the changes described. No past row is changed.
-- Safe to run more than once.

-- 1. Allergy matching ---------------------------------------------------------------------------------------------------

-- A drug name as the separate names in it: 'Vicodin | hydrocodone / acetaminophen' has four. The note the app adds to an
-- automatic substitute names the drug that was rejected, so it is dropped.
CREATE OR REPLACE FUNCTION public.drug_name_parts(p_name text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT COALESCE(array_agg(DISTINCT btrim(part)) FILTER (WHERE btrim(part) <> ''), '{}')
    FROM regexp_split_to_table(regexp_replace(lower(COALESCE(p_name, '')), '\(auto-substitute[^)]*\)?', '', 'g'), ' \| ') whole
    CROSS JOIN LATERAL unnest(ARRAY[whole] || regexp_split_to_array(whole, '\s*[/+]\s*|\s+(and|with)\s+|-')) part
$function$;

-- value_set_has_drug() for several names at once: the set is unpacked once, whatever the number of names.
CREATE OR REPLACE FUNCTION public.value_set_has_any_drug(p_codes jsonb, p_rxcuis text[], p_names text[])
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM (SELECT btrim(c->>'code') code, lower(btrim(c->>'display')) display
                     FROM jsonb_array_elements(CASE jsonb_typeof(p_codes) WHEN 'array' THEN p_codes ELSE '[]' END) c) k
     WHERE k.code = ANY (p_rxcuis)
        OR (length(k.display) >= 5
            AND EXISTS (SELECT 1 FROM unnest(p_names) n
                         WHERE starts_with(n, k.display) AND substr(n, length(k.display) + 1, 1) !~ '[a-z]')))
$function$;

-- The class of drugs a charted allergy rules out, or NULL. This is the floor under the governed value sets, not a
-- replacement: they are still asked first. A cefazolin allergy rules out cefazolin only (its side chain is unique);
-- penicillin and cephalosporins do not rule each other out, except where the side chain is shared.
CREATE OR REPLACE FUNCTION public.allergy_family_conflict(p_allergy text, p_drug text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  WITH d AS (SELECT array_to_string(drug_name_parts(p_drug), ' | ') t, lower(COALESCE(p_allergy, '')) a)
  SELECT f.name FROM d CROSS JOIN (VALUES
    (1, 'penicillin',
        'penicillin|\mpcn\M|cillin\M|amoxiclav|augmentin|zosyn|tazocin|unasyn|bicillin|\mpen[- ]?vk\M|amoxil|beta[- ]?lactam',
        'cillin\M|amoxiclav|augmentin|zosyn|tazocin|unasyn|bicillin|\mpen[- ]?vk\M|amoxil|timentin|pfizerpen'),
    (2, 'cephalosporin', 'cephalosporin|beta[- ]?lactam',
        '\mcef|\mceph|keflex|ancef|kefzol|rocephin|maxipime|fortaz|tazicef|omnicef|zinacef|suprax|teflaro'),
    (3, 'cefazolin', 'cefazolin|ancef|kefzol', 'cefazolin|ancef|kefzol'),
    (4, 'cephalosporin with the ceftriaxone side chain', 'ceftriaxone|rocephin|cefotaxime|cefepime|maxipime|cefpodoxime',
        'ceftriaxone|rocephin|cefotaxime|cefepime|maxipime|cefpodoxime'),
    (5, 'aminopenicillin side chain', 'ampicillin|amoxicillin|amoxil|augmentin|unasyn|cephalexin|keflex|cefaclor|cefadroxil',
        'ampicillin|amoxicillin|amoxiclav|amoxil|augmentin|unasyn|cephalexin|keflex|cefaclor|cefadroxil'),
    (6, 'carbapenem', 'penem\M|beta[- ]?lactam', 'penem\M|merrem|invanz|primaxin'),
    (7, 'sulfonamide antibiotic', '\msulfa\M|\msulfa drugs?|sulfonamide|sulfameth|sulfadiaz|bactrim|septra|co[- ]?trimox',
        'sulfameth|sulfadiaz|sulfisox|sulfacet|sulfasal|bactrim|septra|co[- ]?trimox|\mtmp\M|\msmx\M|celecoxib|celebrex'),
    (8, 'phenanthrene opioid',
        'codeine|morphin|hydromorph|hydrocod|oxycod|oxymorph|\mopioid|\mopiate|narcotic|dilaudid|percocet|vicodin|norco',
        'codeine|morphin|hydromorph|hydrocod|oxycod|oxymorph|levorphanol|ms contin|roxanol|dilaudid|percocet|oxycontin|roxicodone|vicodin|norco|lortab|tylenol #? ?[34]'),
    (9, 'NSAID or aspirin',
        'nsaid|aspirin|acetylsal|\masa\M|ibuprofen|naproxen|ketorolac|diclofenac|meloxicam|celecoxib|indomet|ketoprofen|advil|motrin|aleve|toradol',
        'aspirin|acetylsal|\masa\M|ibuprofen|naproxen|ketorolac|diclofenac|meloxicam|celecoxib|indomet|ketoprofen|flurbiprofen|oxaprozin|etodolac|piroxicam|sulindac|nabumetone|diflunisal|ecotrin|excedrin|advil|motrin|aleve|toradol|mobic|celebrex|voltaren|alka-?seltzer'),
    (10, 'iodinated contrast', 'contrast|\miodine\M|iodinated|iohexol|iopamidol|iodixanol|iopromide|omnipaque|isovue|visipaque',
        'iohexol|iopamidol|iodixanol|iopromide|ioversol|diatriz|iothalam|omnipaque|isovue|visipaque|ultravist|optiray|gastrografin|iodinated contrast'),
    (11, 'macrolide', 'macrolide|thromycin|zithromax|biaxin', 'thromycin|zithromax|z-?pak|biaxin'),
    (12, 'fluoroquinolone', 'quinolone|floxacin|cipro\M|levaquin', 'floxacin|cipro\M|levaquin|avelox'),
    (13, 'tetracycline', 'cycline\M', 'cycline\M'),
    (14, 'aminoglycoside', 'aminoglyc|gentamicin|tobramycin|amikacin|streptomycin', 'gentamicin|tobramycin|amikacin|streptomycin|neomycin'),
    (15, 'ACE inhibitor', '\mace[- ]?inhib|\macei\M|(lisino|enala|rami|capto|benaze|quina|fosino|perindo)pril',
        '(lisino|enala|rami|capto|benaze|quina|fosino|perindo|trandola|moexi)pril|zestril|prinivil|vasotec|entresto|sacubitril'),
    (16, 'heparin', 'heparin|\mhit\M|enoxaparin|lovenox|dalteparin', 'heparin|enoxaparin|lovenox|dalteparin|fragmin|tinzaparin'),
    (17, 'acetaminophen', 'acetaminophen|paracetamol|tylenol',
        'acetaminophen|paracetamol|tylenol|percocet|vicodin|norco|lortab|excedrin')
  ) f(n, name, allergy_re, drug_re)
   WHERE d.a ~ f.allergy_re AND d.t ~ f.drug_re
  UNION ALL
  -- The same substance by name. Words for a salt or a form say nothing about the substance.
  SELECT 'same substance (' || w || ')' FROM d CROSS JOIN LATERAL regexp_split_to_table(d.a, '[^a-z]+') w
   WHERE length(w) >= 5 AND d.t ~ ('\m' || w || '\M')
     AND w <> ALL (ARRAY['sodium','potassium','calcium','magnesium','chloride','hydrochloride','sulfate','acetate','tartrate',
       'phosphate','citrate','allergy','allergies','class','drugs','antibiotic','antibiotics','medication','medications',
       'tablet','tablets','capsule','solution','injection','injectable','extended','release','human','bovine','porcine',
       'vitamin','intolerance','reaction','topical','unknown','other','oral'])
  LIMIT 1
$function$;

-- (live) Rule 1. Changed: p_name may hold several names separated by ' | '; each name, and each ingredient of a
-- combination, is looked up; a code adds the formulary's name for it; 'PCN' and 'ASA' are not too short to count; the
-- other-allergies field of the patient (contrast is charted there) is read; pass 3 is the built-in class list.
CREATE OR REPLACE FUNCTION public.medication_allergy_conflict(p_mrn text, p_rxcuis text[], p_name text)
 RETURNS TABLE(allergy text, drug_set text, allergen_set text, set_size integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH chart AS MATERIALIZED (
    SELECT btrim(a.substance) substance, btrim(a.substance_rxcui) rxcui, btrim(a.substance_snomed) snomed
      FROM allergies a
     WHERE a.mrn = p_mrn AND btrim(a.substance) <> ''
       AND lower(COALESCE(a.status, 'active')) !~ '^\s*(inactive|resolved|refuted|entered)'
    UNION
    SELECT btrim(x), NULL, NULL
      FROM patients p
      CROSS JOIN LATERAL regexp_split_to_table(
        regexp_replace(concat_ws(';', p.allergies, p.environmental_allergies), '\([^)]*\)', '', 'g'), '[;,\n]') x
     WHERE p.mrn = p_mrn AND length(btrim(x)) >= 3
       AND x !~* '^\s*(nkd?a\M|none|no known|not known|unknown|denies)'
       AND NOT EXISTS (SELECT 1 FROM allergies a WHERE a.mrn = p_mrn AND lower(btrim(a.substance)) = lower(btrim(x)))
  ), drug AS MATERIALIZED (
    SELECT concat_ws(' | ', NULLIF(btrim(p_name), ''),
             (SELECT string_agg(DISTINCT f.drug_name, ' | ') FROM formulary_catalog f
               WHERE f.rxnorm_code = ANY (p_rxcuis))) names
     WHERE EXISTS (SELECT 1 FROM chart)
  ), parts AS MATERIALIZED (
    SELECT drug_name_parts(names) names FROM drug
  ), drug_sets AS MATERIALIZED (
    SELECT v.id, v.name, v.codes, jsonb_array_length(v.codes) n
      FROM custom_value_sets v CROSS JOIN parts
     WHERE v.status = 'published' AND jsonb_typeof(v.codes) = 'array'
       AND value_set_has_any_drug(v.codes, p_rxcuis, parts.names)
  )
  SELECT s.allergy, s.drug_set, s.allergen_set, s.n FROM (
    SELECT c.substance allergy, d.name drug_set, NULL::text allergen_set, d.n, 1 pass
      FROM drug_sets d JOIN chart c
        ON EXISTS (SELECT 1 FROM unnest(allergy_class_terms(d.name)) t WHERE position(t IN lower(c.substance)) > 0)
        OR (cardinality(allergy_class_terms(d.name)) > 0
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(d.codes) k WHERE btrim(k->>'code') IN (c.rxcui, c.snomed)))
    UNION ALL
    SELECT c.substance, d.name, g.name, d.n, 2
      FROM value_set_dependencies dd
      JOIN drug_sets d ON d.id = dd.value_set_id
      JOIN value_set_dependencies gd ON gd.consumer = dd.consumer AND gd.lookup_mode = 'allergen'
                                    AND btrim(gd.purpose) = btrim(dd.purpose)
      JOIN custom_value_sets g ON g.id = gd.value_set_id AND g.status = 'published' AND jsonb_typeof(g.codes) = 'array'
      JOIN chart c
        ON EXISTS (SELECT 1 FROM jsonb_array_elements(g.codes) k
                    WHERE btrim(k->>'code') IN (c.rxcui, c.snomed)
                       OR (length(c.substance) >= 4 AND position(lower(c.substance) IN lower(k->>'display')) > 0))
     WHERE dd.consumer = 'Safety Alerts Engine · Drug-Allergy' AND dd.lookup_mode = 'drug'
       AND btrim(dd.purpose) <> ''
    UNION ALL
    SELECT c.substance, 'built-in class list: ' || fam.name, NULL, 5, 3
      FROM chart c CROSS JOIN drug CROSS JOIN LATERAL (SELECT allergy_family_conflict(c.substance, drug.names) name) fam
     WHERE fam.name IS NOT NULL
  ) s
  ORDER BY s.pass, s.n, s.drug_set, s.allergy
  LIMIT 1
$function$;

-- 2. Stroke and head CT -------------------------------------------------------------------------------------------------

-- (live) Changed: brand names, glycoprotein inhibitors, cangrelor, 'ASA'; each name in p_name is looked up in the set.
-- Same words as src/lib/stroke-safety.ts.
CREATE OR REPLACE FUNCTION public.is_antithrombotic(p_rxcuis text[], p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(lower(p_name), '')
         ~ '(^|[^a-z])(aspirin|acetylsalicylic|asa([^a-z]|$)|ecotrin|excedrin|aggrenox|clopidogrel|plavix|ticagrelor|brilinta|prasugrel|effient|cangrelor|eptifibatide|tirofiban|abciximab|dipyridamole|cilostazol|apixaban|eliquis|rivaroxaban|xarelto|edoxaban|savaysa|dabigatran|pradaxa|warfarin|coumadin|jantoven|heparin|enoxaparin|lovenox|dalteparin|fragmin|tinzaparin|fondaparinux|arixtra|argatroban|bivalirudin|alteplase|activase|tenecteplase|tnkase|reteplase)'
      OR COALESCE(p_rxcuis && ARRAY['1191','32968','1116632','613391','3521','21107'], false)
      OR EXISTS (SELECT 1 FROM custom_value_sets v
                  WHERE v.name = 'Anticoagulants' AND v.status = 'published'
                    AND value_set_has_any_drug(v.codes, p_rxcuis, drug_name_parts(p_name)))
$function$;

-- Does a CT report describe a bleed? A "no ..." covers what follows it up to a stop, a "but", or a new finding after a
-- comma or a "with". A report it misreads is read as a bleed, never as clear. Same as ctShowsHaemorrhage() in stroke-safety.ts.
CREATE OR REPLACE FUNCTION public.ct_shows_haemorrhage(p_text text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT regexp_replace(
           regexp_replace(
             regexp_replace(lower(COALESCE(p_text, '')),
               ',? +(but|however|although|there (is|are)|shows?|demonstrates?) ', '. ', 'g'),
             '(,| with) *(?=(an?|acute|new|large|small|moderate|tiny|trace|left|right|bilateral|subtle) )', '. ', 'g'),
           '(^|[^a-z])(no|without|negative for|absence of)[^a-z][^.;]*', ' ', 'g')
         ~ 'ha?emorrhag|ha?ematoma|bleed|(subarachnoid|intraventricular|subdural|epidural) blood|(^|[^a-z])(ich|sah|sdh|edh)([^a-z]|$)'
$function$;

-- (live) Changed: a study without any report text does not clear the patient, a cancelled one is ignored, and the report
-- is read by ct_shows_haemorrhage().
CREATE OR REPLACE FUNCTION public.medication_stroke_ct_conflict(p_mrn text, p_rxcuis text[], p_name text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  p record;
  ct text;
BEGIN
  IF NOT is_antithrombotic(p_rxcuis, p_name) THEN RETURN NULL; END IF;
  SELECT chief_complaint, snomed_codes, admission_time INTO p FROM patients WHERE mrn = p_mrn;
  IF NOT FOUND OR lower(p.chief_complaint) ~ 'follow[- ]?up' THEN RETURN NULL; END IF;
  IF NOT is_acute_stroke_complaint(p.chief_complaint) AND NOT EXISTS (
       SELECT 1 FROM custom_value_sets v CROSS JOIN LATERAL jsonb_array_elements(v.codes) c
        WHERE v.name = 'SPEHR Ischemic Stroke' AND v.status = 'published'
          AND (c->>'code' = ANY (p.snomed_codes)
               OR EXISTS (SELECT 1 FROM conditions x
                           WHERE x.mrn = p_mrn AND x.category = 'encounter-diagnosis'
                             AND x.clinical_status = 'active' AND x.snomed_code = c->>'code'))) THEN
    RETURN NULL;
  END IF;
  -- The indication line of a report ("rule out haemorrhage") is a question, not a finding.
  SELECT CASE WHEN btrim(COALESCE(r.impression, '')) ~* '^(see (the )?report.?)?$'
              THEN regexp_replace(r.report_text, 'indication:[^\n]*', '', 'gi') ELSE r.impression END
    INTO ct
    FROM radiology_orders r
   WHERE r.patient_mrn = p_mrn
     AND (upper(r.modality) = 'CT' OR r.exam_type ~* '(^|[^a-z])ct([^a-z]|$)')
     AND concat_ws(' ', r.exam_type, r.body_part) ~* 'head|brain'
     AND (r.resulted_at IS NOT NULL OR lower(r.status) IN ('reported', 'resulted', 'completed', 'final'))
     AND COALESCE(r.status, '') !~* '^cancel'
     AND btrim(concat(r.impression, r.report_text)) <> ''
     AND r.ordered_at >= COALESCE(p.admission_time, r.ordered_at) - interval '6 hours'
   ORDER BY COALESCE(r.resulted_at, r.ordered_at) DESC
   LIMIT 1;
  IF NOT FOUND THEN RETURN 'no_ct'; END IF;
  IF ct_shows_haemorrhage(ct) THEN RETURN 'haemorrhage'; END IF;
  RETURN NULL;
END $function$;

-- 3. The gate --------------------------------------------------------------------------------------------------------------

-- Stopping a drug that was already given once: the dose stays on record, the later ones are not given.
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS stopped_at timestamptz;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS stopped_by text;

-- An override that counts: a named person, and a reason in words. There is no login, so the database can insist on a
-- name and keep it; it cannot check whose it is. Same rule as isReason() in src/lib/order-basket.ts.
CREATE OR REPLACE FUNCTION public.alert_override_counts(p_status text, p_decided_by text, p_rationale text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT p_status = 'Overridden'
     AND length(regexp_replace(COALESCE(p_decided_by, ''), '[^[:alpha:]]', '', 'g')) >= 2
     AND p_decided_by !~* '^\s*(auto|ai|system|automation|automated|simulation|human|clinician|physician|doctor|pharmacist|unknown|anonymous|user|test|none)\M'
     AND length(regexp_replace(COALESCE(p_rationale, ''), '[^[:alpha:]]', '', 'g')) >= 5
     AND position('SLA auto-resolved' IN p_rationale) = 0
$function$;

-- (live) Changed: the override must pass alert_override_counts() and be for the drug the order is for.
CREATE OR REPLACE FUNCTION public.raise_medication_alert(p_order medication_orders, p_rule text, p_kind text, p_message text, p_sets text[], p_allergy text, p_score integer, p_review interval)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_mrn text := COALESCE(p_order.patient_mrn, p_order.mrn);
  v_name text := COALESCE(NULLIF(p_order.rxnorm_display, ''), NULLIF(p_order.medication_name, ''),
                          NULLIF(p_order.drug_name, ''), p_order.rxnorm_code,
                          p_order.medication, p_order.drug, p_order.name, 'Unnamed drug');
  v_code text := COALESCE(NULLIF(btrim(p_order.rxnorm_code), ''), lower(v_name));
  v_marker text;
  a clinical_safety_alerts;
BEGIN
  v_marker := '[' || p_rule || ':' || v_code || ']';
  SELECT * INTO a FROM clinical_safety_alerts WHERE medication_order_id = p_order.id AND rule_id = p_rule;
  IF NOT FOUND THEN
    UPDATE clinical_safety_alerts SET medication_order_id = p_order.id
     WHERE id = (SELECT x.id FROM clinical_safety_alerts x
                  WHERE x.mrn = v_mrn AND x.medication_order_id IS NULL AND x.status = 'Pending Review'
                    AND position(v_marker IN x.family) > 0
                  ORDER BY x.created_at DESC LIMIT 1)
    RETURNING * INTO a;
  END IF;
  IF a.id IS NULL THEN
    INSERT INTO clinical_safety_alerts (mrn, patient_name, facility_name, kind, drug, allergy_name, family, severity,
                                        status, auto_resolve_at, risk_score, medication_order_id, rule_id, created_by_type)
    SELECT v_mrn, COALESCE(p_order.patient_name, p.name), COALESCE(p.facility_name, p_order.facility_name), p_kind,
           v_name, p_allergy,
           p_message || ' · Value Sets: ' || array_to_string(p_sets, ', ') || ' ' || v_marker || ' (' || v_name || ')',
           'high', 'Pending Review', now() + p_review, p_score, p_order.id, p_rule, 'automation'
      FROM (SELECT 1) one LEFT JOIN patients p ON p.mrn = v_mrn
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO auto_doc_logs (mrn, stage, level, message, meta, created_by_type)
      VALUES (v_mrn, 'safety-alert', 'error', p_message,
              jsonb_build_object('ruleKey', p_rule, 'kind', p_kind, 'severity', 'HIGH', 'triggerCode', v_code,
                'triggerDisplay', v_name, 'drug', v_name, 'allergy_name', p_allergy, 'valueSetNames', to_jsonb(p_sets),
                'source', 'medication_safety_gate'),
              'automation');
    END IF;
    RETURN 'pending';
  END IF;
  IF a.status = 'Pending Review' THEN RETURN 'pending'; END IF;
  -- An override of one drug does not cover another one written into the same order.
  IF alert_override_counts(a.status, a.decided_by, a.rationale)
     AND lower(btrim(a.drug)) IN (lower(btrim(p_order.rxnorm_display)), lower(btrim(p_order.medication_name)),
                                  lower(btrim(p_order.drug_name)), lower(btrim(p_order.rxnorm_code)), lower(v_name)) THEN
    RETURN 'overridden';
  END IF;
  RETURN 'rejected';
END $function$;
REVOKE ALL ON FUNCTION public.raise_medication_alert(medication_orders, text, text, text, text[], text, int, interval)
  FROM PUBLIC, anon, authenticated;

-- (live) Changes are marked with their finding.
CREATE OR REPLACE FUNCTION public.medication_safety_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s text := upper(btrim(COALESCE(NEW.status, '')));
  was text := CASE WHEN TG_OP = 'UPDATE' THEN upper(btrim(COALESCE(OLD.status, ''))) END;
  v_mrn text;
  v_name text := COALESCE(NULLIF(NEW.medication_name, ''), NULLIF(NEW.drug_name, ''), NULLIF(NEW.rxnorm_display, ''),
                          NEW.medication, NEW.drug, NEW.name);
  -- [B1] Every name on the order: a conflict in any of them counts.
  v_names text := concat_ws(' | ', NULLIF(NEW.medication_name, ''), NULLIF(NEW.drug_name, ''), NULLIF(NEW.rxnorm_display, ''),
                            NULLIF(NEW.medication, ''), NULLIF(NEW.drug, ''), NULLIF(NEW.name, ''));
  v_rx text[] := array_remove(ARRAY[NULLIF(btrim(NEW.rxnorm_code), ''), NULLIF(btrim(NEW.ingredient_rxcui), '')], NULL);
  v_ct text;
  v_verdicts text[] := '{}';
  al record;
BEGIN
  -- [M6] Whose order it is decides which allergies are checked, so it has to be one patient.
  IF btrim(COALESCE(NEW.patient_mrn, '')) = '' THEN NEW.patient_mrn := NULLIF(btrim(NEW.mrn), ''); END IF;
  IF btrim(COALESCE(NEW.mrn, '')) = '' THEN NEW.mrn := NEW.patient_mrn; END IF;
  v_mrn := NEW.patient_mrn;
  IF v_mrn IS NULL THEN RAISE EXCEPTION 'A medication order needs a patient'; END IF;
  IF NEW.mrn <> v_mrn THEN RAISE EXCEPTION 'A medication order cannot name two patients (% and %)', v_mrn, NEW.mrn; END IF;

  IF was = 'ADMINISTERED' THEN
    -- A dose that was given stays on record as given; a late alert cannot turn it back into an order.
    -- [M6] Nor can a slower automation, and what was given, to whom, when and by whom is not rewritten.
    IF s !~ '^(ADMINISTERED|CANCEL|DISCONTINU|VOID|ENTERED IN ERROR)' THEN NEW.status := OLD.status; END IF;
    IF v_mrn IS DISTINCT FROM COALESCE(OLD.patient_mrn, OLD.mrn)
       OR lower(btrim(COALESCE(NEW.medication_name, NEW.drug_name))) IS DISTINCT FROM lower(btrim(COALESCE(OLD.medication_name, OLD.drug_name))) THEN
      RAISE EXCEPTION '% was already given: another drug or patient is another order', COALESCE(OLD.medication_name, OLD.drug_name);
    END IF;
    NEW.dose := COALESCE(OLD.dose, NEW.dose);
    NEW.route := COALESCE(OLD.route, NEW.route);
    NEW.frequency := COALESCE(OLD.frequency, NEW.frequency);
    NEW.administered_at := COALESCE(OLD.administered_at, NEW.administered_at);
    NEW.administered_by := COALESCE(OLD.administered_by, NEW.administered_by);
    NEW.ordering_physician := COALESCE(OLD.ordering_physician, NEW.ordering_physician);
    NEW.verified_by := COALESCE(OLD.verified_by, NEW.verified_by);
    RETURN NEW;
  END IF;

  IF was = 'HOME MEDICATION' AND s NOT IN ('HOME MEDICATION', 'ORDERED', 'CANCELLED', 'DISCONTINUED') THEN
    -- Only a clinician continuing it ('Ordered') makes a home medication an inpatient order.
    NEW.status := OLD.status;
    RETURN NEW;
  END IF;

  -- [M7] The alert of an order that is stopped has nothing left to decide; decided later, it could order a substitute.
  IF TG_OP = 'UPDATE' AND s <> was AND s ~ '^(CANCEL|DISCONTINU|VOID|ENTERED IN ERROR|STOPPED)' THEN
    UPDATE clinical_safety_alerts SET status = 'Rejected', decided_by = 'Auto (simulation)', decided_at = now(),
           rationale = 'The order was stopped before this alert was decided.'
     WHERE medication_order_id = NEW.id AND status = 'Pending Review';
  END IF;

  -- [M6] A verified order whose dose changes is verified again.
  IF was IN ('APPROVED', 'DISPENSED') AND s IN ('APPROVED', 'DISPENSED')
     AND (NEW.dose, NEW.route, NEW.frequency) IS DISTINCT FROM (OLD.dose, OLD.route, OLD.frequency) THEN
    NEW.status := 'PENDING_VERIFICATION';
    NEW.approved_at := NULL;
    NEW.verified_by := NULL;
    s := 'PENDING_VERIFICATION';
  END IF;

  IF s IN ('HOME MEDICATION', 'HELD_SAFETY_REVIEW')
     OR s ~ '^(REJECTED|CANCEL|DISCONTINU|DENIED|VOID|ENTERED IN ERROR|STOPPED)'
     OR (TG_OP = 'UPDATE' AND s = was AND NEW.rxnorm_code IS NOT DISTINCT FROM OLD.rxnorm_code
         AND NEW.ingredient_rxcui IS NOT DISTINCT FROM OLD.ingredient_rxcui
         AND NEW.medication_name IS NOT DISTINCT FROM OLD.medication_name
         AND NEW.drug_name IS NOT DISTINCT FROM OLD.drug_name
         AND (NEW.rxnorm_display, NEW.medication, NEW.drug, NEW.name)
             IS NOT DISTINCT FROM (OLD.rxnorm_display, OLD.medication, OLD.drug, OLD.name)
         AND v_mrn IS NOT DISTINCT FROM COALESCE(OLD.patient_mrn, OLD.mrn)) THEN
    RETURN NEW;
  END IF;

  SELECT * INTO al FROM medication_allergy_conflict(v_mrn, v_rx, v_names);
  IF FOUND THEN
    v_verdicts := v_verdicts || raise_medication_alert(NEW, 'rule1-drug-allergy', 'Drug-Allergy',
      '⚠ Allergy Conflict — ' || COALESCE(NULLIF(NEW.rxnorm_display, ''), v_name, NEW.rxnorm_code, 'the drug') || ' matches "' || al.allergy
        || '" allergy documented for this patient (value set: ' || al.drug_set || ')',
      array_remove(ARRAY[al.drug_set, al.allergen_set], NULL), al.allergy,
      CASE WHEN al.set_size <= 5 THEN 68 WHEN al.set_size > 100 THEN 52 ELSE 58 END, interval '45 seconds');
  END IF;

  v_ct := medication_stroke_ct_conflict(v_mrn, v_rx, v_names);
  IF v_ct IS NOT NULL THEN
    -- Waits for the CT, not for the 45-second review window (release_stroke_ct_holds); rejected after a day.
    v_verdicts := v_verdicts || raise_medication_alert(NEW, 'rule17-antithrombotic-before-ct', 'Clinical-Acuity',
      CASE v_ct WHEN 'no_ct'
        THEN '🔴 Antithrombotic before head CT — acute stroke: hold until a head CT result excludes haemorrhage'
        ELSE '🔴 Antithrombotic with haemorrhage on head CT — contraindicated' END,
      ARRAY['Anticoagulants', 'SPEHR Ischemic Stroke'], NULL, 95,
      CASE v_ct WHEN 'no_ct' THEN interval '24 hours' ELSE interval '45 seconds' END);
  END IF;

  -- [M1] Any other rule's alert that was upheld stops the order too, not only the two this gate raises itself.
  IF 'rejected' = ANY (v_verdicts) OR (was = 'REJECTED_SAFETY_ALERT' AND NOT 'overridden' = ANY (v_verdicts))
     OR EXISTS (SELECT 1 FROM clinical_safety_alerts a
                 WHERE a.medication_order_id = NEW.id AND a.status = 'Rejected'
                   AND a.rule_id IS DISTINCT FROM 'rule1-drug-allergy'
                   AND a.rule_id IS DISTINCT FROM 'rule17-antithrombotic-before-ct') THEN
    NEW.status := 'REJECTED_SAFETY_ALERT';
    RETURN NEW;
  END IF;
  IF 'pending' = ANY (v_verdicts) OR EXISTS (
       SELECT 1 FROM clinical_safety_alerts a WHERE a.medication_order_id = NEW.id AND a.status = 'Pending Review') THEN
    NEW.status := 'HELD_SAFETY_REVIEW';
    RETURN NEW;
  END IF;

  IF s IN ('DISPENSED', 'ADMINISTERED') THEN
    IF btrim(COALESCE(NEW.verified_by, '')) = '' OR NEW.verified_by LIKE 'Automated Verification%' THEN
      NEW.verified_by := facility_pharmacist(NEW.facility_name) || ' (simulated)';
    END IF;
    NEW.approved_at := COALESCE(NEW.approved_at, now());
  END IF;
  RETURN NEW;
END $function$;

-- 4. Repeat doses -----------------------------------------------------------------------------------------------------------

-- Hours between doses; 0 for a drug given once; NULL when the text does not say. As parseFrequency() in worklists.ts,
-- and 'Q4H PRN' has its four hours too.
CREATE OR REPLACE FUNCTION public.dose_interval_hours(p_frequency text)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE
    WHEN f ~ '^(Q|EVERY )\s*\d+\s*(H|HR|HRS|HOURS)?(\s+(PRN|AS NEEDED).*)?$' THEN substring(f FROM '\d+')::numeric
    WHEN f ~ '^(DAILY|QD|QHS|QAM|QPM|ONCE DAILY|NIGHTLY)( PRN)?$' THEN 24
    WHEN f ~ '^(BID|TWICE DAILY)( PRN)?$' THEN 12
    WHEN f ~ '^(TID|THREE TIMES DAILY)( PRN)?$' THEN 8
    WHEN f ~ '^(QID|FOUR TIMES DAILY)( PRN)?$' THEN 6
    WHEN f ~ '^(WEEKLY|QWEEK)$' THEN 168
    WHEN f ~ '^(ONCE|STAT|BOLUS|ONE TIME|X1)$' THEN 0
  END FROM (SELECT upper(btrim(COALESCE(p_frequency, ''))) f) x
$function$;

-- (live) Changed: see [M2] and [M3].
CREATE OR REPLACE FUNCTION public.mar_dose_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  o medication_orders;
  v_mrn text;
  v_name text;
  v_names text;
  v_rx text[];
  al record;
  v_last timestamptz;
  v_given int;
  v_hours numeric;
  m text[];
BEGIN
  IF NEW.medication_order_id IS NULL THEN
    -- [M3] A dose without an order is recorded, but never one the chart rules out.
    v_mrn := COALESCE(NULLIF(btrim(NEW.patient_mrn), ''), NEW.mrn);
    SELECT * INTO al FROM medication_allergy_conflict(v_mrn, NULL, NEW.medication_name);
    IF FOUND THEN RAISE EXCEPTION '% conflicts with the charted % allergy', NEW.medication_name, al.allergy; END IF;
    IF medication_stroke_ct_conflict(v_mrn, NULL, NEW.medication_name) IS NOT NULL THEN
      RAISE EXCEPTION '% must wait for a head CT without haemorrhage', NEW.medication_name;
    END IF;
    RETURN NEW;
  END IF;
  -- [M3] Locked, so two nurses giving the same drug are looked at one after the other.
  SELECT * INTO o FROM medication_orders WHERE id = NEW.medication_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The medication order no longer exists'; END IF;
  IF upper(btrim(COALESCE(o.status, ''))) <> 'ADMINISTERED' THEN
    RAISE EXCEPTION 'This order is % and cannot be given as a repeat dose', COALESCE(o.status, 'without a status');
  END IF;
  IF btrim(COALESCE(NEW.given_by, '')) = '' THEN RAISE EXCEPTION 'A dose needs the name of the person giving it'; END IF;
  IF NEW.due_at IS NULL THEN RAISE EXCEPTION 'A repeat dose needs its due time'; END IF;

  v_mrn := COALESCE(o.patient_mrn, o.mrn);
  v_name := COALESCE(NULLIF(o.medication_name, ''), NULLIF(o.drug_name, ''), o.medication, o.drug, o.name);
  v_names := concat_ws(' | ', NULLIF(o.medication_name, ''), NULLIF(o.drug_name, ''), NULLIF(o.rxnorm_display, ''),
                       NULLIF(o.medication, ''), NULLIF(o.drug, ''), NULLIF(o.name, ''));
  v_rx := array_remove(ARRAY[NULLIF(btrim(o.rxnorm_code), ''), NULLIF(btrim(o.ingredient_rxcui), '')], NULL);

  -- [M2] The order has ended: stopped by a clinician, or its duration has run out.
  IF o.stopped_at IS NOT NULL THEN
    RAISE EXCEPTION '% was discontinued by %', v_name, COALESCE(o.stopped_by, 'a clinician');
  END IF;
  SELECT GREATEST(o.administered_at, max(l.given_at)), count(l.id) + 1 INTO v_last, v_given
    FROM mar_logs l WHERE l.medication_order_id = o.id;
  m := regexp_match(lower(COALESCE(o.duration, '')), '(\d+)\s*(dose|hour|day|week)');
  IF m IS NOT NULL AND (
       (m[2] = 'dose' AND v_given >= m[1]::int)
       OR (m[2] <> 'dose' AND now() >= o.administered_at + (m[1] || ' ' || m[2])::interval)) THEN
    RAISE EXCEPTION '% was ordered for % and that has ended', v_name, o.duration;
  END IF;

  -- [M3] The due time comes from the browser; the interval since the last dose does not.
  v_hours := dose_interval_hours(o.frequency);
  IF v_hours = 0 THEN RAISE EXCEPTION '% was ordered to be given once', v_name; END IF;
  IF v_hours IS NOT NULL AND now() < v_last + v_hours * interval '1 hour' - LEAST(interval '1 hour', v_hours * interval '30 minutes') THEN
    RAISE EXCEPTION 'Too early: % is ordered % and was last given at % UTC', v_name, o.frequency,
      to_char(v_last AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI');
  END IF;

  IF EXISTS (SELECT 1 FROM clinical_safety_alerts a
              WHERE a.medication_order_id = o.id AND a.status IN ('Pending Review', 'Rejected')) THEN
    RAISE EXCEPTION '% has a safety alert that is open or was upheld', v_name;
  END IF;
  SELECT * INTO al FROM medication_allergy_conflict(v_mrn, v_rx, v_names);
  IF FOUND AND NOT EXISTS (SELECT 1 FROM clinical_safety_alerts a
                            WHERE a.medication_order_id = o.id AND a.rule_id = 'rule1-drug-allergy'
                              AND alert_override_counts(a.status, a.decided_by, a.rationale)) THEN
    RAISE EXCEPTION '% conflicts with the charted % allergy', v_name, al.allergy;
  END IF;
  -- [M2] A bleed found after the first dose stops the next one.
  IF medication_stroke_ct_conflict(v_mrn, v_rx, v_names) IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM clinical_safety_alerts a
                      WHERE a.medication_order_id = o.id AND a.rule_id = 'rule17-antithrombotic-before-ct'
                        AND alert_override_counts(a.status, a.decided_by, a.rationale)) THEN
    RAISE EXCEPTION '% must wait for a head CT without haemorrhage', v_name;
  END IF;

  NEW.mrn := v_mrn;
  NEW.patient_mrn := v_mrn;
  NEW.medication_name := v_name;
  NEW.given_at := now();
  NEW.administered_at := now();
  NEW.administered_by := NEW.given_by;
  RETURN NEW;
END $function$;

-- 5. Decisions on alerts ------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.clinical_safety_alert_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_auto boolean := COALESCE(NEW.decided_by, '') ~* '^\s*(auto|ai)\M';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.mrn, NEW.kind, NEW.drug, NEW.rule_id, NEW.allergy_name) IS DISTINCT FROM (OLD.mrn, OLD.kind, OLD.drug, OLD.rule_id, OLD.allergy_name)
       OR (OLD.medication_order_id IS NOT NULL AND NEW.medication_order_id IS DISTINCT FROM OLD.medication_order_id)
       OR (OLD.risk_score IS NOT NULL AND NEW.risk_score IS DISTINCT FROM OLD.risk_score) THEN
      RAISE EXCEPTION 'What a safety alert is about cannot be changed';
    END IF;
    IF OLD.status <> 'Pending Review' THEN
      -- The one change left: taking an override back.
      IF NEW.status <> OLD.status AND NOT (OLD.status = 'Overridden' AND NEW.status = 'Rejected') THEN
        RAISE EXCEPTION 'This safety alert was already decided (%). Place a new order instead', OLD.status;
      END IF;
      IF NEW.status = OLD.status AND (NEW.decided_by, NEW.rationale, NEW.decided_at)
                                     IS DISTINCT FROM (OLD.decided_by, OLD.rationale, OLD.decided_at) THEN
        RAISE EXCEPTION 'The decision on a safety alert cannot be rewritten';
      END IF;
    END IF;
    IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  END IF;
  IF NEW.status = 'Pending Review' THEN RETURN NEW; END IF;

  NEW.decided_at := now();
  IF NEW.status = 'Overridden' THEN
    IF v_auto THEN
      -- The simulation settles low scores and CT holds (which the gate checks again); never an allergy, never at birth.
      IF TG_OP = 'INSERT' OR NEW.kind = 'Drug-Allergy'
         OR (COALESCE(NEW.risk_score, 50) >= 50 AND NEW.rule_id IS DISTINCT FROM 'rule17-antithrombotic-before-ct') THEN
        RAISE EXCEPTION 'Only a clinician can override this safety alert';
      END IF;
    ELSIF NOT alert_override_counts(NEW.status, NEW.decided_by, NEW.rationale) THEN
      RAISE EXCEPTION 'Overriding a safety alert needs the name of the clinician and a reason in words';
    ELSE
      INSERT INTO audit_events (data_context, operation, actor, notes, detail)
      VALUES ('safety_alert:' || NEW.id, 'decision_recorded', NEW.decided_by, NEW.rationale,
              jsonb_build_object('decision', NEW.status, 'mrn', NEW.mrn, 'rule_id', NEW.rule_id, 'drug', NEW.drug,
                'allergy', NEW.allergy_name, 'medication_order_id', NEW.medication_order_id));
    END IF;
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_clinical_safety_alert_guard ON public.clinical_safety_alerts;
CREATE TRIGGER trg_clinical_safety_alert_guard BEFORE INSERT OR UPDATE ON public.clinical_safety_alerts
  FOR EACH ROW EXECUTE FUNCTION public.clinical_safety_alert_guard();

-- 6. Cancelled is final, in any spelling, and takes no result --------------------------------------------------------------------
-- Still skipped rather than refused: the writers that act on a list of orders (sweep, watchdog) must not fail as a whole
-- because one of them was just cancelled. Screens find out from the number of rows they changed.
DROP TRIGGER IF EXISTS trg_cancelled_is_final ON public.medication_orders;
CREATE TRIGGER trg_cancelled_is_final BEFORE UPDATE ON public.medication_orders
  FOR EACH ROW WHEN (OLD.status ~* '^\s*(cancel|discontinu|void|entered in error)'
    AND (NEW.status IS DISTINCT FROM OLD.status
         OR (NEW.administered_at IS DISTINCT FROM OLD.administered_at)))
  EXECUTE FUNCTION public.keep_cancelled_order();
DROP TRIGGER IF EXISTS trg_cancelled_is_final ON public.lab_orders;
CREATE TRIGGER trg_cancelled_is_final BEFORE UPDATE ON public.lab_orders
  FOR EACH ROW WHEN (OLD.status ~* '^\s*(cancel|discontinu|void|entered in error)'
    AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.result_value IS DISTINCT FROM OLD.result_value
         OR NEW.results_data IS DISTINCT FROM OLD.results_data OR NEW.resulted_at IS DISTINCT FROM OLD.resulted_at))
  EXECUTE FUNCTION public.keep_cancelled_order();
DROP TRIGGER IF EXISTS trg_cancelled_is_final ON public.radiology_orders;
CREATE TRIGGER trg_cancelled_is_final BEFORE UPDATE ON public.radiology_orders
  FOR EACH ROW WHEN (OLD.status ~* '^\s*(cancel|discontinu|void|entered in error)'
    AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.report_text IS DISTINCT FROM OLD.report_text
         OR NEW.impression IS DISTINCT FROM OLD.impression OR NEW.resulted_at IS DISTINCT FROM OLD.resulted_at))
  EXECUTE FUNCTION public.keep_cancelled_order();

-- 7. Critical results -----------------------------------------------------------------------------------------------------------

-- (live) Changed: also the critical values written to the laboratory order itself (the laboratory board does that) when
-- no lab_results row repeats them. Two minutes: most orders get their lab_results row in that time.
CREATE OR REPLACE FUNCTION public.open_critical_results(p_facility text DEFAULT NULL::text, p_mrn text DEFAULT NULL::text)
 RETURNS TABLE(result_kind text, result_id uuid, mrn text, patient_name text, room text, patient_status text, facility_name text, department text, test_name text, result_text text, reference_range text, resulted_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH critical AS (
    SELECT 'lab'::text AS kind, r.id, r.mrn, COALESCE(NULLIF(r.test_name, ''), r.panel_name) AS test,
           concat_ws(' ', r.result_value, r.unit) AS result, r.reference_range AS ref, r.created_at AS at
      FROM lab_results r
     WHERE upper(r.flag) = 'CRITICAL'
    UNION ALL
    SELECT 'lab', l.id, l.patient_mrn, l.test_type, e.result, e.ref, COALESCE(l.resulted_at, l.updated_at)
      FROM lab_orders l
      CROSS JOIN LATERAL (
        SELECT string_agg(concat_ws(' ', x->>'test', x->>'value', x->>'unit'), ', ') result, min(x->>'referenceRange') ref
          FROM jsonb_array_elements(CASE jsonb_typeof(l.results_data) WHEN 'array' THEN l.results_data ELSE '[]' END) x
         WHERE upper(x->>'flag') = 'CRITICAL') e
     WHERE e.result IS NOT NULL AND lower(l.status) IN ('reported', 'resulted', 'completed')
       AND COALESCE(l.resulted_at, l.updated_at) < now() - interval '2 minutes'
       AND NOT EXISTS (SELECT 1 FROM lab_results r
                        WHERE r.mrn = l.patient_mrn AND upper(r.flag) = 'CRITICAL'
                          AND l.test_type IN (r.test_name, r.panel_name)
                          AND r.created_at BETWEEN l.created_at - interval '5 minutes'
                                               AND COALESCE(l.resulted_at, l.updated_at) + interval '1 hour')
    UNION ALL
    SELECT 'imaging', o.id, o.patient_mrn, o.exam_type, o.impression, NULL, COALESCE(o.resulted_at, o.updated_at)
      FROM radiology_orders o
     WHERE lower(o.status) = 'reported' AND o.impression IS NOT NULL
       AND (o.pending_critical
            OR (o.impression ~* '\mcritical (result|finding)' AND o.impression !~* '\mno critical (result|finding)'))
  )
  SELECT c.kind, c.id, c.mrn,
         COALESCE(NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.name, c.mrn),
         p.room, p.status, p.facility_name, p.assigned_department, c.test, c.result, c.ref, c.at
    FROM critical c
    JOIN patients p ON p.mrn = c.mrn
   WHERE (p_facility IS NULL OR p.facility_name = p_facility)
     AND (p_mrn IS NULL OR p.mrn = p_mrn)
     AND NOT EXISTS (
       SELECT 1 FROM critical_result_acks a
        WHERE a.result_kind = c.kind AND a.result_id = c.id AND a.action = 'acknowledge'
          AND NOT EXISTS (SELECT 1 FROM critical_result_acks u WHERE u.retracts_id = a.id))
   ORDER BY c.at, c.id
$function$;

-- (live) Changed: the critical value of a laboratory order can be acknowledged; an imaging study only when critical.
CREATE OR REPLACE FUNCTION public.critical_result_ack_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  orig critical_result_acks;
BEGIN
  NEW.acknowledged_at := now();
  IF NEW.action = 'retract' THEN
    SELECT * INTO orig FROM critical_result_acks WHERE id = NEW.retracts_id AND action = 'acknowledge';
    IF NOT FOUND THEN RAISE EXCEPTION 'There is no acknowledgement to undo'; END IF;
    IF orig.acknowledged_by IS DISTINCT FROM NEW.acknowledged_by THEN
      RAISE EXCEPTION 'Only % can undo this acknowledgement', orig.acknowledged_by;
    END IF;
    IF orig.acknowledged_at < now() - interval '1 minute' THEN
      RAISE EXCEPTION 'The time to undo this acknowledgement has passed';
    END IF;
    NEW.result_kind := orig.result_kind;
    NEW.result_id := orig.result_id;
    NEW.mrn := orig.mrn;
    NEW.facility_name := orig.facility_name;
    NEW.result_summary := orig.result_summary;
    NEW.resulted_at := orig.resulted_at;
    RETURN NEW;
  END IF;

  IF NEW.result_kind = 'lab' THEN
    SELECT r.mrn, p.facility_name, r.created_at,
           concat_ws(' ', COALESCE(NULLIF(r.test_name, ''), r.panel_name) || ':', r.result_value, r.unit)
      INTO NEW.mrn, NEW.facility_name, NEW.resulted_at, NEW.result_summary
      FROM lab_results r LEFT JOIN patients p ON p.mrn = r.mrn
     WHERE r.id = NEW.result_id AND upper(r.flag) = 'CRITICAL';
    IF NOT FOUND THEN
      SELECT c.mrn, c.facility_name, c.resulted_at, concat_ws(': ', c.test_name, c.result_text)
        INTO NEW.mrn, NEW.facility_name, NEW.resulted_at, NEW.result_summary
        FROM lab_orders l CROSS JOIN LATERAL open_critical_results(NULL, l.patient_mrn) c
       WHERE l.id = NEW.result_id AND c.result_id = l.id;
    END IF;
  ELSE
    SELECT o.patient_mrn, COALESCE(p.facility_name, o.facility_name), COALESCE(o.resulted_at, o.updated_at),
           o.exam_type || ': ' || o.impression
      INTO NEW.mrn, NEW.facility_name, NEW.resulted_at, NEW.result_summary
      FROM radiology_orders o LEFT JOIN patients p ON p.mrn = o.patient_mrn
     WHERE o.id = NEW.result_id AND o.impression IS NOT NULL
       AND (o.pending_critical OR o.impression ~* '\mcritical (result|finding)');
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'This critical result no longer exists'; END IF;
  RETURN NEW;
END $function$;

-- 8. Indexes, log lines, grants -------------------------------------------------------------------------------------------------

-- 'aspirin' and 'Aspirin ' are one drug.
DROP INDEX IF EXISTS public.medication_orders_inflight_unique;
CREATE UNIQUE INDEX medication_orders_inflight_unique
  ON public.medication_orders (patient_mrn, lower(btrim(COALESCE(medication_name, drug_name))))
  WHERE patient_mrn IS NOT NULL
    AND status IS DISTINCT FROM 'Administered'
    AND status IS DISTINCT FROM 'Home Medication'
    AND status IS DISTINCT FROM 'Cancelled';
DROP INDEX IF EXISTS public.lab_orders_inflight_unique;
CREATE UNIQUE INDEX lab_orders_inflight_unique
  ON public.lab_orders (patient_mrn, lower(btrim(test_type)))
  WHERE patient_mrn IS NOT NULL
    AND lower(status) <> ALL (ARRAY['reported', 'resulted', 'completed', 'cancelled']);
-- Order entry, the chart and the worklists read orders by patient.
CREATE INDEX IF NOT EXISTS medication_orders_patient_mrn_idx ON public.medication_orders (patient_mrn);
CREATE INDEX IF NOT EXISTS lab_orders_patient_mrn_idx ON public.lab_orders (patient_mrn);

-- What the browser itself records in the log (it had no insert policy, so these lines were lost in silence): the care
-- tasks of an order set, alerts and discharge checks. Nothing else, and nothing it wrote can be changed.
DROP POLICY IF EXISTS auto_doc_logs_browser_insert ON public.auto_doc_logs;
CREATE POLICY auto_doc_logs_browser_insert ON public.auto_doc_logs
  FOR INSERT TO anon, authenticated
  WITH CHECK (stage IN ('cds-order-set', 'safety-alert', 'nlp-validate', 'discharge-conformance')
              AND length(message) <= 4000);
GRANT INSERT ON public.auto_doc_logs TO anon, authenticated;

-- The browser's role needs none of these on clinical records.
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.medication_orders, public.clinical_safety_alerts, public.mar_logs, public.lab_orders, public.radiology_orders
  FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
