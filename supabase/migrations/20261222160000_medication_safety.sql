-- Medication safety at the database: no path (browser, sweep, Auto Doc, pharmacy queue, stuck-order healer) can give
-- a drug the chart says must not be given. The browser's Safety Alerts engine only runs while a tab is open, and
-- sweep_stalled_clinical_orders() administered everything two minutes after the order.
--
--   1. medication_safety_gate(), BEFORE INSERT OR UPDATE on medication_orders:
--        * drug-allergy conflict (rule1-drug-allergy, same matching as src/lib/safety-alerts-engine.ts) and an
--          antithrombotic for an acute stroke with no head CT result, or a haemorrhage on it
--          (rule17-antithrombotic-before-ct): the order becomes HELD_SAFETY_REVIEW and gets its
--          clinical_safety_alerts row. Only a person's override of that order's alert, with a reason, releases it.
--        * an order with any alert still pending, or already rejected, cannot move forward.
--        * a 'Home Medication' row is a record, not an order: automation cannot dispense or administer it.
--        * a pharmacist verification (name, time) is recorded before an order is Dispensed or Administered.
--   2. _ghost_insert_med_from_class() records home medications as 'Home Medication'.
--   3. sweep_stalled_clinical_orders(): automatic decisions are signed 'Auto (simulation)', never a doctor; an allergy
--      alert is never auto-overridden; stroke holds are released once a head CT result exists.
-- Past rows are left as they are. Safe to run more than once.

-- Home medications must not block a new inpatient order for the same drug.
DROP INDEX IF EXISTS public.medication_orders_inflight_unique;
CREATE UNIQUE INDEX medication_orders_inflight_unique
  ON public.medication_orders (patient_mrn, COALESCE(medication_name, drug_name))
  WHERE patient_mrn IS NOT NULL
    AND status IS DISTINCT FROM 'Administered'
    AND status IS DISTINCT FROM 'Home Medication';

-- classTokensWithAliases() of supabase/functions/_shared/safety-alerts-matching.ts: the words of a value set's name
-- that name an allergy class, plus the aliases of the governed classes. Parity is tested in medication-safety.db.test.ts.
CREATE OR REPLACE FUNCTION public.allergy_class_terms(p_set_name text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
AS $function$
  WITH base AS (
    SELECT COALESCE(array_agg(DISTINCT w COLLATE "C" ORDER BY w COLLATE "C"), '{}') t
      FROM regexp_split_to_table(
             lower(regexp_replace(regexp_replace(p_set_name, '\([^)]*\)', ' ', 'g'), '[^A-Za-z]+', ' ', 'g')), '\s+') w
     WHERE length(w) >= 4
       AND w <> ALL (ARRAY['allergy','allergies','allergen','allergens','hypersensitivity','class','drug','drugs',
             'medication','medications','agents','agent','rxnorm','snomed','loinc','optum','spehr','auto','with'])
  )
  SELECT t || CASE array_to_string(t, ' ')
    WHEN 'antibacterial sulfonamide' THEN ARRAY['sulfa','sulfa drugs','sulfonamide','sulfonamides','sulfamethoxazole',
      'bactrim','co-trimoxazole','co trimoxazole','cotrimoxazole','septra']
    WHEN 'opioid phenanthrene' THEN ARRAY['codeine','morphine','hydrocodone','oxycodone','hydromorphone','opiate',
      'opiates','narcotic','narcotics']
    WHEN 'cefazolin' THEN ARRAY['cefazolin','ancef','kefzol']
    WHEN 'nsaids' THEN ARRAY['nsaid','ibuprofen','naproxen','ketorolac','diclofenac','meloxicam','celecoxib',
      'indomethacin','aspirin']
    ELSE '{}'::text[] END
    FROM base
$function$;

-- Is a drug (by code, or by a name that starts with a member's name) in a value set's codes?
CREATE OR REPLACE FUNCTION public.value_set_has_drug(p_codes jsonb, p_rxcuis text[], p_name text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE jsonb_typeof(p_codes) WHEN 'array' THEN p_codes ELSE '[]' END) c
     WHERE btrim(c->>'code') = ANY (p_rxcuis)
        OR (length(btrim(c->>'display')) >= 5
            AND starts_with(lower(btrim(p_name)), lower(btrim(c->>'display')))
            AND substr(lower(btrim(p_name)), length(btrim(c->>'display')) + 1, 1) !~ '[a-z]'))
$function$;

-- Rule 1 of the Safety Alerts engine: the most specific published value set that holds the drug and names, or
-- contains, an allergy on the chart; else the bound allergen + drug set pairs. The allergies on the patient header
-- count too when the allergies table has no row for that substance yet (it is coded minutes after admission).
CREATE OR REPLACE FUNCTION public.medication_allergy_conflict(p_mrn text, p_rxcuis text[], p_name text)
 RETURNS TABLE(allergy text, drug_set text, allergen_set text, set_size int)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH chart AS MATERIALIZED (
    SELECT btrim(a.substance) substance, btrim(a.substance_rxcui) rxcui, btrim(a.substance_snomed) snomed
      FROM allergies a
     WHERE a.mrn = p_mrn AND lower(COALESCE(a.status, 'active')) = 'active' AND btrim(a.substance) <> ''
    UNION
    SELECT btrim(x), NULL, NULL
      FROM patients p
      CROSS JOIN LATERAL regexp_split_to_table(regexp_replace(p.allergies, '\([^)]*\)', '', 'g'), '[;,]') x
     WHERE p.mrn = p_mrn AND length(btrim(x)) >= 4
       AND x !~* '^\s*(nkda|none|no known|not known|unknown|denies)'
       AND NOT EXISTS (SELECT 1 FROM allergies a WHERE a.mrn = p_mrn AND lower(btrim(a.substance)) = lower(btrim(x)))
  ), drug_sets AS MATERIALIZED (
    SELECT v.id, v.name, v.codes, jsonb_array_length(v.codes) n
      FROM custom_value_sets v
     WHERE EXISTS (SELECT 1 FROM chart) AND v.status = 'published' AND jsonb_typeof(v.codes) = 'array'
       AND value_set_has_drug(v.codes, p_rxcuis, p_name)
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
  ) s
  ORDER BY s.pass, s.n, s.drug_set, s.allergy
  LIMIT 1
$function$;

-- An acute stroke by its presenting words. A follow-up visit or a past stroke is not one. Same patterns as
-- src/lib/stroke-safety.ts (tested for parity).
CREATE OR REPLACE FUNCTION public.is_acute_stroke_complaint(p_text text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT lower(COALESCE(p_text, '')) !~ 'follow[- ]?up'
     AND regexp_replace(lower(COALESCE(p_text, '')),
           '(heat ?|(history of|prior|previous|old|past) (an? )?(ischa?emic )?)(stroke|cva)', ' ', 'g')
         ~ '(^|[^a-z])(stroke|cva|cerebrovascular accident|cerebral infarct|slurr[a-z]* (of )?speech|speech (is )?slurr|(facial|face) droop|hemipar|hemipleg|aphasia|((right|left|one)[- ]sided|unilateral) (weakness|numbness|paralysis))'
$function$;

CREATE OR REPLACE FUNCTION public.is_antithrombotic(p_rxcuis text[], p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(lower(p_name), '')
         ~ '(^|[^a-z])(aspirin|acetylsalicylic|clopidogrel|ticagrelor|prasugrel|dipyridamole|cilostazol|apixaban|rivaroxaban|edoxaban|dabigatran|warfarin|heparin|enoxaparin|dalteparin|tinzaparin|fondaparinux|argatroban|bivalirudin|alteplase|tenecteplase|reteplase)'
      OR p_rxcuis && ARRAY['1191','32968','1116632','613391','3521','21107']
      OR EXISTS (SELECT 1 FROM custom_value_sets v
                  WHERE v.name = 'Anticoagulants' AND v.status = 'published'
                    AND value_set_has_drug(v.codes, p_rxcuis, p_name))
$function$;

-- Why an antithrombotic may not be given yet: 'no_ct' (acute stroke, no head CT result this admission), 'haemorrhage'
-- (the CT shows one), or NULL.
CREATE OR REPLACE FUNCTION public.medication_stroke_ct_conflict(p_mrn text, p_rxcuis text[], p_name text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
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
  SELECT COALESCE(NULLIF(r.impression, ''), r.report_text, '') INTO ct
    FROM radiology_orders r
   WHERE r.patient_mrn = p_mrn
     AND (upper(r.modality) = 'CT' OR r.exam_type ~* '(^|[^a-z])ct([^a-z]|$)')
     AND concat_ws(' ', r.exam_type, r.body_part) ~* 'head|brain'
     AND (r.resulted_at IS NOT NULL OR lower(r.status) IN ('reported', 'resulted', 'completed', 'final'))
     AND r.ordered_at >= COALESCE(p.admission_time, r.ordered_at) - interval '6 hours'
   ORDER BY COALESCE(r.resulted_at, r.ordered_at) DESC
   LIMIT 1;
  IF NOT FOUND THEN RETURN 'no_ct'; END IF;
  IF regexp_replace(lower(ct), '(^|[^a-z])(no|without|negative for|absence of)[^a-z][^.;]*', ' ', 'g')
       ~ 'ha?emorrhag|ha?ematoma|bleed' THEN
    RETURN 'haemorrhage';
  END IF;
  RETURN NULL;
END $function$;

-- The clinical pharmacist of a facility: the staff roster if it has one, else the roster the app shows
-- (STAFF_BY_FACILITY in src/lib/facility-context.tsx).
CREATE OR REPLACE FUNCTION public.facility_pharmacist(p_facility text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT name FROM staff_roster
      WHERE facility = p_facility AND role = 'pharmacist' AND active ORDER BY name LIMIT 1),
    CASE p_facility
      WHEN 'St. Jude Medical Center' THEN 'Amina Diop, PharmD'
      WHEN 'City General Infirmary' THEN 'Chloe Kim, PharmD'
      WHEN 'County Health Pavilion' THEN 'Fatima Al-Sayed, PharmD'
      WHEN 'Srik Health Clinic' THEN 'Xavier Dupont, PharmD'
      ELSE 'Elena Rostova, PharmD' END)
$function$;

-- Raise one safety alert for an order (once per order and rule: clinical_safety_alerts_med_order_rule_uniq) and say
-- where that alert stands: 'pending', 'rejected' or 'overridden' (by a person, with a reason). An alert the browser
-- raised for the same drug this admission without naming the order is adopted instead of duplicated.
CREATE OR REPLACE FUNCTION public.raise_medication_alert(
  p_order medication_orders, p_rule text, p_kind text, p_message text, p_sets text[], p_allergy text,
  p_score int, p_review interval)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_mrn text := COALESCE(p_order.patient_mrn, p_order.mrn);
  v_name text := COALESCE(NULLIF(p_order.rxnorm_display, ''), NULLIF(p_order.medication_name, ''),
                          NULLIF(p_order.drug_name, ''), p_order.rxnorm_code);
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
  -- A person overrode it: named, with a reason. An automatic decision never counts.
  IF a.status = 'Overridden' AND btrim(COALESCE(a.decided_by, '')) <> '' AND a.decided_by !~* '^(auto( |$)|ai safety)'
     AND btrim(COALESCE(a.rationale, '')) <> '' AND position('SLA auto-resolved' IN a.rationale) = 0 THEN
    RETURN 'overridden';
  END IF;
  RETURN 'rejected';
END $function$;

CREATE OR REPLACE FUNCTION public.medication_safety_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s text := upper(btrim(COALESCE(NEW.status, '')));
  was text := CASE WHEN TG_OP = 'UPDATE' THEN upper(btrim(COALESCE(OLD.status, ''))) END;
  v_mrn text := COALESCE(NEW.patient_mrn, NEW.mrn);
  v_name text := COALESCE(NULLIF(NEW.medication_name, ''), NULLIF(NEW.drug_name, ''), NULLIF(NEW.rxnorm_display, ''),
                          NEW.medication, NEW.drug, NEW.name);
  v_rx text[] := array_remove(ARRAY[NULLIF(btrim(NEW.rxnorm_code), ''), NULLIF(btrim(NEW.ingredient_rxcui), '')], NULL);
  v_ct text;
  v_verdicts text[] := '{}';
  al record;
BEGIN
  IF was = 'ADMINISTERED' THEN
    -- A dose that was given stays on record as given; a late alert cannot turn it back into an order.
    IF s IN ('HELD_SAFETY_REVIEW', 'REJECTED_SAFETY_ALERT', 'PENDING_PHARMACY') THEN NEW.status := OLD.status; END IF;
    RETURN NEW;
  END IF;

  IF was = 'HOME MEDICATION' AND s NOT IN ('HOME MEDICATION', 'ORDERED', 'CANCELLED', 'DISCONTINUED') THEN
    -- Only a clinician continuing it ('Ordered') makes a home medication an inpatient order.
    NEW.status := OLD.status;
    RETURN NEW;
  END IF;

  IF s IN ('HOME MEDICATION', 'HELD_SAFETY_REVIEW')
     OR s ~ '^(REJECTED|CANCEL|DISCONTINU|DENIED|VOID|ENTERED IN ERROR|STOPPED)'
     OR (TG_OP = 'UPDATE' AND s = was AND NEW.rxnorm_code IS NOT DISTINCT FROM OLD.rxnorm_code
         AND NEW.ingredient_rxcui IS NOT DISTINCT FROM OLD.ingredient_rxcui
         AND NEW.medication_name IS NOT DISTINCT FROM OLD.medication_name
         AND NEW.drug_name IS NOT DISTINCT FROM OLD.drug_name
         AND v_mrn IS NOT DISTINCT FROM COALESCE(OLD.patient_mrn, OLD.mrn)) THEN
    RETURN NEW;
  END IF;

  IF v_mrn IS NOT NULL THEN
    SELECT * INTO al FROM medication_allergy_conflict(v_mrn, v_rx, v_name);
    IF FOUND THEN
      v_verdicts := v_verdicts || raise_medication_alert(NEW, 'rule1-drug-allergy', 'Drug-Allergy',
        '⚠ Allergy Conflict — ' || COALESCE(NULLIF(NEW.rxnorm_display, ''), v_name) || ' matches "' || al.allergy
          || '" allergy documented for this patient (value set: ' || al.drug_set || ')',
        array_remove(ARRAY[al.drug_set, al.allergen_set], NULL), al.allergy,
        CASE WHEN al.set_size <= 5 THEN 68 WHEN al.set_size > 100 THEN 52 ELSE 58 END, interval '45 seconds');
    END IF;

    v_ct := medication_stroke_ct_conflict(v_mrn, v_rx, v_name);
    IF v_ct IS NOT NULL THEN
      -- Waits for the CT, not for the 45-second review window (release_stroke_ct_holds); rejected after a day.
      v_verdicts := v_verdicts || raise_medication_alert(NEW, 'rule17-antithrombotic-before-ct', 'Clinical-Acuity',
        CASE v_ct WHEN 'no_ct'
          THEN '🔴 Antithrombotic before head CT — acute stroke: hold until a head CT result excludes haemorrhage'
          ELSE '🔴 Antithrombotic with haemorrhage on head CT — contraindicated' END,
        ARRAY['Anticoagulants', 'SPEHR Ischemic Stroke'], NULL, 95,
        CASE v_ct WHEN 'no_ct' THEN interval '24 hours' ELSE interval '45 seconds' END);
    END IF;
  END IF;

  IF 'rejected' = ANY (v_verdicts) OR (was = 'REJECTED_SAFETY_ALERT' AND NOT 'overridden' = ANY (v_verdicts)) THEN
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

DROP TRIGGER IF EXISTS trg_medication_safety_gate ON public.medication_orders;
CREATE TRIGGER trg_medication_safety_gate BEFORE INSERT OR UPDATE ON public.medication_orders
  FOR EACH ROW EXECUTE FUNCTION public.medication_safety_gate();

-- Settle the stroke holds: a head CT without haemorrhage releases the order; one with haemorrhage sends the alert to
-- the normal automatic rejection; an order already rejected or cancelled closes its alert.
CREATE OR REPLACE FUNCTION public.release_stroke_ct_holds()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  v_ct text;
  n int := 0;
BEGIN
  FOR r IN
    SELECT a.id alert_id, m.id order_id, m.status, a.mrn,
           array_remove(ARRAY[m.rxnorm_code, m.ingredient_rxcui], NULL) rx,
           COALESCE(NULLIF(m.medication_name, ''), m.drug_name) drug
      FROM clinical_safety_alerts a LEFT JOIN medication_orders m ON m.id = a.medication_order_id
     WHERE a.rule_id = 'rule17-antithrombotic-before-ct' AND a.status = 'Pending Review'
       FOR UPDATE OF a SKIP LOCKED
  LOOP
    IF r.status IS DISTINCT FROM 'HELD_SAFETY_REVIEW' THEN
      UPDATE clinical_safety_alerts SET status = 'Rejected', decided_by = 'Auto (simulation)', decided_at = now(),
             rationale = 'The order is no longer waiting (' || COALESCE(r.status, 'removed') || ').'
       WHERE id = r.alert_id;
      CONTINUE;
    END IF;
    v_ct := medication_stroke_ct_conflict(r.mrn, r.rx, r.drug);
    IF v_ct IS NULL THEN
      UPDATE clinical_safety_alerts SET status = 'Overridden', decided_by = 'Auto (simulation)', decided_at = now(),
             rationale = 'Head CT resulted with no haemorrhage: hold released.'
       WHERE id = r.alert_id;
      UPDATE medication_orders SET status = 'PENDING_PHARMACY', updated_at = now() WHERE id = r.order_id;
      n := n + 1;
    ELSIF v_ct = 'haemorrhage' THEN
      UPDATE clinical_safety_alerts SET auto_resolve_at = LEAST(auto_resolve_at, now()) WHERE id = r.alert_id;
    END IF;
  END LOOP;
  RETURN n;
END $function$;

-- Internal: only the gate and the sweep call these.
REVOKE ALL ON FUNCTION public.raise_medication_alert(medication_orders, text, text, text, text[], text, int, interval)
  FROM PUBLIC, anon, authenticated;

-- Home medications: recorded, not ordered. (Only the status changes.)
CREATE OR REPLACE FUNCTION public._ghost_insert_med_from_class(
      p_mrn TEXT,
      p_patient_name TEXT,
      p_facility TEXT,
      p_ordering_doc TEXT,
      p_classes TEXT[],
      p_fallback_name TEXT,
      p_fallback_dose TEXT,
      p_fallback_route TEXT,
      p_fallback_freq TEXT,
      p_fallback_rxnorm TEXT
    )
    RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'public'
    AS $fn$
    DECLARE
      r RECORD;
      v_drug_name TEXT; v_dose TEXT; v_route TEXT; v_freq TEXT; v_rxnorm TEXT; v_display TEXT;
    BEGIN
      SELECT rxnorm_code, drug_name, strength, dose_form, full_display, typical_route, typical_frequency
        INTO r
        FROM public.formulary_catalog
       WHERE drug_class = ANY(p_classes)
         AND rxnorm_code IS NOT NULL
       ORDER BY random()
       LIMIT 1;

      IF r.rxnorm_code IS NULL THEN
        v_drug_name := p_fallback_name;
        v_dose      := p_fallback_dose;
        v_route     := p_fallback_route;
        v_freq      := p_fallback_freq;
        v_rxnorm    := p_fallback_rxnorm;
        v_display   := p_fallback_name;
      ELSE
        v_drug_name := COALESCE(NULLIF(r.drug_name,''), split_part(r.full_display,' ',1));
        v_dose      := COALESCE(NULLIF(r.strength,''), p_fallback_dose);
        v_route     := CASE lower(COALESCE(r.typical_route,''))
                         WHEN 'oral' THEN 'PO'
                         WHEN 'subcutaneous' THEN 'SubQ'
                         WHEN 'subq' THEN 'SubQ'
                         WHEN '' THEN p_fallback_route
                         ELSE r.typical_route
                       END;
        v_freq      := COALESCE(NULLIF(r.typical_frequency,''), p_fallback_freq);
        v_rxnorm    := r.rxnorm_code;
        v_display   := COALESCE(NULLIF(r.full_display,''), v_drug_name);
      END IF;

      INSERT INTO public.medication_orders
        (mrn, patient_mrn, patient_name, drug_name, medication_name, dose, route, frequency,
         rxnorm_code, rxnorm_display, coding_source, status, ordering_physician, ordered_by,
         facility_name, created_by_type)
      VALUES
        (p_mrn, p_mrn, p_patient_name, v_drug_name, v_drug_name, v_dose, v_route, v_freq,
         v_rxnorm, v_display, 'ghost-admission-automation', 'Home Medication',
         p_ordering_doc, p_ordering_doc, p_facility, 'automation');
    END;
    $fn$;

-- As live, with automatic decisions signed 'Auto (simulation)', allergy alerts always rejected, and stroke holds settled.
CREATE OR REPLACE FUNCTION public.sweep_stalled_clinical_orders()
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
  alert_row RECORD;
  decision text;
  physician_name text := 'Auto (simulation)'; -- who made the automatic decision: never a doctor
  orig_order RECORD;
  now_iso timestamptz := now();
  score int;
  reason_text text;
  alt_drug_name text;
  alt_dose text;
  alt_route text;
  alt_freq text;
  alt_rxnorm text;
  alt_rxnorm_display text;
  src_drug text;
  in_penicillin_set boolean;
  lab_row RECORD;
  lr RECORD;
  automation_on boolean;
BEGIN
  SELECT COALESCE(automation_enabled, true) INTO automation_on
  FROM system_settings
  WHERE id = 1;

  IF automation_on IS NULL THEN
    automation_on := true;
  END IF;

  IF automation_on THEN
    UPDATE medication_orders mo
       SET status = 'Pending Verification',
           approved_at = COALESCE(mo.approved_at, now_iso),
           updated_at = now_iso
     WHERE upper(mo.status) IN ('ORDERED')
       AND mo.created_at < now_iso - interval '30 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM clinical_safety_alerts a
          WHERE a.medication_order_id = mo.id
            AND a.status = 'Pending Review'
       );

    UPDATE medication_orders mo
       SET status = 'Dispensed',
           dispensed_at = COALESCE(mo.dispensed_at, now_iso),
           updated_at = now_iso
     WHERE upper(mo.status) IN ('PENDING VERIFICATION', 'PENDING_VERIFICATION', 'PENDING_PHARMACY', 'PENDING')
       AND mo.created_at < now_iso - interval '45 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM clinical_safety_alerts a
          WHERE a.medication_order_id = mo.id
            AND a.status = 'Pending Review'
       );

    UPDATE medication_orders mo
       SET status = 'Administered',
           administered_at = COALESCE(mo.administered_at, now_iso),
           updated_at = now_iso
     WHERE upper(mo.status) IN ('DISPENSED')
       AND mo.created_at < now_iso - interval '90 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM clinical_safety_alerts a
          WHERE a.medication_order_id = mo.id
            AND a.status = 'Pending Review'
       );
  END IF;

  IF automation_on THEN
    UPDATE lab_orders
       SET status = 'Processing',
           collected_at = COALESCE(collected_at, now_iso)
     WHERE upper(status) IN ('ORDERED', 'PENDING COLLECTION')
       AND created_at < now_iso - interval '30 seconds';

    FOR lab_row IN
      SELECT * FROM lab_orders
      WHERE upper(status) = 'PROCESSING'
        AND created_at < now_iso - interval '90 seconds'
    LOOP
      SELECT * INTO lr FROM resolve_simulated_lab_result(lab_row.test_type);
      IF lr.loinc_code IS NOT NULL THEN
        UPDATE lab_orders SET
          status = 'Reported',
          resulted_at = COALESCE(resulted_at, now_iso),
          result_value = COALESCE(result_value, lr.analyte || ': ' || lr.value_num || ' ' || lr.unit || ' [' || lr.flag || ', ref ' || lr.reference_range || '] — auto-finalized by workflow sweep'),
          loinc_code = COALESCE(loinc_code, lr.loinc_code),
          loinc_display = COALESCE(loinc_display, lr.loinc_display),
          coding_source = COALESCE(coding_source, 'protocol'),
          coded_at = COALESCE(coded_at, now_iso),
          results_data = COALESCE(results_data, jsonb_build_array(jsonb_build_object(
            'test', lr.analyte, 'name', lr.analyte, 'analyte', lr.analyte,
            'value', lr.value_num, 'unit', lr.unit, 'flag', lr.flag,
            'reference', lr.reference_range, 'range', lr.reference_range, 'referenceRange', lr.reference_range,
            'loinc', lr.loinc_code
          )))
        WHERE id = lab_row.id;
      ELSE
        UPDATE lab_orders SET
          status = 'Reported',
          resulted_at = now_iso,
          result_value = COALESCE(result_value, lab_row.test_type || ': finalized by workflow sweep — structured value pending terminology mapping')
        WHERE id = lab_row.id;
      END IF;

      UPDATE patients
         SET unread_labs_alert = true
       WHERE mrn = lab_row.patient_mrn;
    END LOOP;
  END IF;

  -- Safety-alert SLA auto-decision — gated the same way as the blocks above.
  IF automation_on THEN
    PERFORM public.release_stroke_ct_holds();

    FOR alert_row IN
      SELECT * FROM clinical_safety_alerts
      WHERE status = 'Pending Review'
        AND now_iso >= COALESCE(auto_resolve_at, created_at + interval '45 seconds')
      ORDER BY created_at
    LOOP
      score := COALESCE(alert_row.risk_score, 50);
      -- An allergy alert is never overridden automatically.
      decision := CASE WHEN score >= 50 OR alert_row.kind = 'Drug-Allergy' THEN 'Rejected' ELSE 'Overridden' END;

      reason_text := 'Risk score ' || score || '/100 (threshold: score >= 50 = auto-Reject, < 50 = auto-Override; allergy = always Reject) -> '
        || decision || '. [SLA auto-resolved by the simulation, no clinician reviewed it — 45s review window expired] '
        || COALESCE(alert_row.family, alert_row.kind, 'Safety alert');

      UPDATE clinical_safety_alerts
      SET status = decision,
          decided_by = physician_name,
          decided_at = now_iso,
          rationale = reason_text,
          updated_at = now_iso
      WHERE id = alert_row.id
        AND status = 'Pending Review';

      IF FOUND AND alert_row.medication_order_id IS NOT NULL THEN
        SELECT * INTO orig_order FROM medication_orders WHERE id = alert_row.medication_order_id;

        IF decision = 'Rejected' THEN
          UPDATE medication_orders SET status = 'REJECTED_SAFETY_ALERT', updated_at = now_iso
          WHERE id = alert_row.medication_order_id;

          IF orig_order.id IS NOT NULL THEN
            src_drug := lower(COALESCE(orig_order.drug_name, orig_order.medication_name, ''));

            -- Reset for every alert: these must never carry over from the previous one.
            alt_drug_name := NULL; alt_dose := NULL; alt_route := NULL; alt_freq := NULL;
            alt_rxnorm := NULL; alt_rxnorm_display := NULL;

            -- Penicillin class by value-set membership (the set bound to the penicillin purpose).
            in_penicillin_set := orig_order.rxnorm_code IS NOT NULL AND EXISTS (
              SELECT 1
                FROM value_set_dependencies d
                JOIN custom_value_sets v ON v.id = d.value_set_id
               WHERE d.consumer = 'Safety Alerts Engine · Drug-Allergy'
                 AND d.lookup_mode = 'drug'
                 AND d.purpose = 'penicillin'
                 AND v.status = 'published'
                 AND v.codes @> jsonb_build_array(jsonb_build_object('code', orig_order.rxnorm_code::text))
            );

            IF in_penicillin_set OR src_drug ~ 'penicillin|amoxicillin|ampicillin|piperacillin|oxacillin|nafcillin|dicloxacillin|ticarcillin|carbenicillin' THEN
              alt_drug_name := 'Azithromycin';
              alt_dose := '500 mg'; alt_route := 'PO'; alt_freq := 'Daily';
              alt_rxnorm := '1298839'; alt_rxnorm_display := 'azithromycin monohydrate';
            ELSIF src_drug ~ 'cefazolin|ceftriaxone|cefepime|cephalexin|cefuroxime|cefdinir' THEN
              alt_drug_name := 'Azithromycin';
              alt_dose := '500 mg'; alt_route := 'PO'; alt_freq := 'Daily';
              alt_rxnorm := '1298839'; alt_rxnorm_display := 'azithromycin monohydrate';
            ELSIF src_drug ~ 'sulfamethoxazole|sulfa|trimethoprim' THEN
              alt_drug_name := 'Nitrofurantoin';
              alt_dose := '100 mg'; alt_route := 'PO'; alt_freq := 'BID';
              alt_rxnorm := '7454'; alt_rxnorm_display := 'nitrofurantoin';
            END IF;
            -- No recognised class: alt_drug_name stays NULL, nothing is re-created, and the rejection
            -- stands for a person to decide. (This used to re-order the same rejected drug.)

            BEGIN
              IF alt_drug_name IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM medication_orders
                WHERE coding_source = 'safety-substitution-sweep'
                  AND patient_mrn = COALESCE(orig_order.patient_mrn, orig_order.mrn, alert_row.mrn)
                  AND drug_name = alt_drug_name
                  AND created_at > now_iso - interval '2 minutes'
              ) THEN
                INSERT INTO medication_orders (
                  patient_mrn, mrn, patient_name, facility_name, drug_name, medication_name,
                  dose, route, frequency, status, ordering_physician, coding_source, term_status, created_by_type,
                  rxnorm_code, rxnorm_display, rxnorm_tty, coded_at
                ) VALUES (
                  COALESCE(orig_order.patient_mrn, orig_order.mrn, alert_row.mrn),
                  COALESCE(orig_order.mrn, alert_row.mrn),
                  orig_order.patient_name,
                  orig_order.facility_name,
                  alt_drug_name,
                  alt_drug_name,
                  alt_dose, alt_route, alt_freq,
                  'PENDING_PHARMACY',
                  physician_name,
                  'safety-substitution-sweep',
                  'Auto-substituted ' || alt_drug_name || ' in place of rejected ' || COALESCE(orig_order.drug_name, orig_order.medication_name, 'medication') || ' (allergy/interaction conflict)',
                  'automation',
                  alt_rxnorm, alt_rxnorm_display,
                  CASE WHEN alt_rxnorm IS NOT NULL THEN 'IN' ELSE NULL END,
                  CASE WHEN alt_rxnorm IS NOT NULL THEN now_iso ELSE NULL END
                );
              END IF;
            EXCEPTION
              WHEN unique_violation THEN
                NULL;
            END;
          END IF;
        ELSE
          UPDATE medication_orders SET status = 'PENDING_PHARMACY', updated_at = now_iso
          WHERE id = alert_row.medication_order_id;
        END IF;

        INSERT INTO cds_overrides (mrn, alert_type, severity, drug_name, condition_name, reason, physician_name, fired_at, decision, patient_name, facility_name, risk_score)
        VALUES (
          alert_row.mrn, alert_row.kind, COALESCE(alert_row.severity,'high'), alert_row.drug,
          CASE WHEN alert_row.kind = 'Drug-Drug' THEN alert_row.drug_b ELSE alert_row.allergy_name END,
          reason_text,
          physician_name, now_iso, decision,
          alert_row.patient_name, alert_row.facility_name, score
        );
      END IF;
    END LOOP;
  END IF;
END;
$function$;
