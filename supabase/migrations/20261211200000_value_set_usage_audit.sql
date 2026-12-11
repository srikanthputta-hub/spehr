-- The Auto Terminologist's usage audit.
--
-- value_set_audit_findings is the "To wire" backlog: things standing between a published value set and being
-- used. refresh_value_set_audit() (called by the cycle) scans live data and keeps three kinds of finding current:
--   unbound_matches_data  a published set no consumer is bound to, yet its codes match live records
--   inert_binding         a set a consumer is bound to, yet its codes match no live record
--   subset_duplicate      a set whose codes are all contained in another published set
-- A third source, 'code_wiring', is written by hand after an engineering audit of the code (things data cannot show,
-- such as a hardcoded list standing in for a set). refresh never touches those.
-- Findings the audit no longer sees resolve themselves; a finding someone dismissed stays dismissed.

CREATE TABLE IF NOT EXISTS public.value_set_audit_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint text NOT NULL UNIQUE,
  kind text NOT NULL,
  value_set_id uuid REFERENCES public.custom_value_sets(id) ON DELETE CASCADE,
  value_set_name text,
  headline text NOT NULL,
  detail text,
  suggested_action text,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  source text NOT NULL DEFAULT 'Auto Terminologist',
  priority integer NOT NULL DEFAULT 50,
  status text NOT NULL DEFAULT 'open',          -- open | done | dismissed | resolved
  note text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS value_set_audit_findings_status_idx ON public.value_set_audit_findings (status, priority);

ALTER TABLE public.value_set_audit_findings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vsaf_anon_select ON public.value_set_audit_findings;
CREATE POLICY vsaf_anon_select ON public.value_set_audit_findings FOR SELECT TO anon, authenticated USING (true);

CREATE OR REPLACE FUNCTION public.refresh_value_set_audit()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n_unbound int := 0;
  n_inert int := 0;
  n_subset int := 0;
  n_resolved int := 0;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _vsa_codes (set_id uuid, code text) ON COMMIT DROP;
  TRUNCATE _vsa_codes;
  INSERT INTO _vsa_codes
  SELECT DISTINCT v.id, btrim(c->>'code')
    FROM public.custom_value_sets v, jsonb_array_elements(coalesce(v.codes, '[]'::jsonb)) c
   WHERE v.status = 'published' AND btrim(coalesce(c->>'code', '')) <> '';
  CREATE INDEX ON _vsa_codes (code);

  CREATE TEMP TABLE IF NOT EXISTS _vsa_matches (set_id uuid, source text, n bigint) ON COMMIT DROP;
  TRUNCATE _vsa_matches;
  INSERT INTO _vsa_matches
  SELECT k.set_id, 'conditions', count(*) FROM public.conditions c JOIN _vsa_codes k ON k.code IN (c.snomed_code, c.icd10_code) GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'medication orders', count(*) FROM public.medication_orders m JOIN _vsa_codes k ON k.code = m.rxnorm_code GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'procedures', count(*) FROM public.procedures p JOIN _vsa_codes k ON k.code IN (p.cpt_code, p.snomed_code) GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'radiology orders', count(*) FROM public.radiology_orders r JOIN _vsa_codes k ON k.code = r.snomed_code GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'lab orders', count(*) FROM public.lab_orders l JOIN _vsa_codes k ON k.code = l.loinc_code GROUP BY k.set_id
  UNION ALL
  SELECT k.set_id, 'allergies', count(*) FROM public.allergies a JOIN _vsa_codes k ON k.code = a.substance_snomed GROUP BY k.set_id;

  CREATE TEMP TABLE IF NOT EXISTS _vsa_seen (fingerprint text) ON COMMIT DROP;
  TRUNCATE _vsa_seen;

  -- 1. unbound but matching live data
  WITH tot AS (
    SELECT set_id, sum(n) total, jsonb_object_agg(source, n) ev FROM _vsa_matches GROUP BY set_id
  ), ins AS (
    INSERT INTO public.value_set_audit_findings
      (fingerprint, kind, value_set_id, value_set_name, headline, detail, suggested_action, evidence, priority)
    SELECT 'unbound_matches_data|' || v.id, 'unbound_matches_data', v.id, v.name,
           v.name || ' matches ' || t.total || ' live records, but nothing uses it',
           'No part of the system is bound to this set, yet its codes appear in the data the app holds.',
           'Bind a consumer: a chart chip, an alert rule, an order-set trigger or a cohort.',
           t.ev, 40
      FROM public.custom_value_sets v JOIN tot t ON t.set_id = v.id
     WHERE v.status = 'published' AND t.total >= 5
       AND NOT EXISTS (SELECT 1 FROM public.value_set_dependencies d WHERE d.value_set_id = v.id)
    ON CONFLICT (fingerprint) DO UPDATE
      SET headline = EXCLUDED.headline, evidence = EXCLUDED.evidence, last_seen_at = now(),
          status = CASE WHEN value_set_audit_findings.status = 'resolved' THEN 'open' ELSE value_set_audit_findings.status END,
          resolved_at = CASE WHEN value_set_audit_findings.status = 'resolved' THEN NULL ELSE value_set_audit_findings.resolved_at END
    RETURNING fingerprint
  ) INSERT INTO _vsa_seen SELECT fingerprint FROM ins;
  GET DIAGNOSTICS n_unbound = ROW_COUNT;

  -- 2. bound but matching nothing
  WITH ins AS (
    INSERT INTO public.value_set_audit_findings
      (fingerprint, kind, value_set_id, value_set_name, headline, detail, suggested_action, evidence, priority)
    SELECT 'inert_binding|' || v.id, 'inert_binding', v.id, v.name,
           v.name || ' is bound, but matches no live record',
           'Bound to ' || (SELECT string_agg(DISTINCT d.consumer, ', ') FROM public.value_set_dependencies d WHERE d.value_set_id = v.id)
             || '. None of its codes appear in conditions, orders, procedures, labs or allergies, so the consumer can never fire on today''s data.',
           'Check the consumer is looking for the right vocabulary or code, or retire the set.',
           '{}'::jsonb, 30
      FROM public.custom_value_sets v
     WHERE v.status = 'published'
       AND EXISTS (SELECT 1 FROM public.value_set_dependencies d WHERE d.value_set_id = v.id)
       AND NOT EXISTS (SELECT 1 FROM _vsa_matches m WHERE m.set_id = v.id)
    ON CONFLICT (fingerprint) DO UPDATE
      SET last_seen_at = now(),
          status = CASE WHEN value_set_audit_findings.status = 'resolved' THEN 'open' ELSE value_set_audit_findings.status END,
          resolved_at = CASE WHEN value_set_audit_findings.status = 'resolved' THEN NULL ELSE value_set_audit_findings.resolved_at END
    RETURNING fingerprint
  ) INSERT INTO _vsa_seen SELECT fingerprint FROM ins;
  GET DIAGNOSTICS n_inert = ROW_COUNT;

  -- 3. fully contained in another published set
  WITH sizes AS (SELECT set_id, count(*) n FROM _vsa_codes GROUP BY set_id),
  pairs AS (
    SELECT a.set_id a_id, b.set_id b_id, count(*) shared
      FROM _vsa_codes a JOIN _vsa_codes b ON a.code = b.code AND a.set_id <> b.set_id
     GROUP BY a.set_id, b.set_id
  ), contained AS (
    SELECT p.a_id, p.b_id FROM pairs p
      JOIN sizes sa ON sa.set_id = p.a_id JOIN sizes sb ON sb.set_id = p.b_id
     WHERE p.shared = sa.n AND sa.n < sb.n
  ), ins AS (
    INSERT INTO public.value_set_audit_findings
      (fingerprint, kind, value_set_id, value_set_name, headline, detail, suggested_action, evidence, priority)
    SELECT 'subset_duplicate|' || a.id || '|' || b.id, 'subset_duplicate', a.id, a.name,
           a.name || ' is fully contained in ' || b.name,
           'Every code in ' || a.name || ' is also in ' || b.name || ', which finds more records.',
           'Retire ' || a.name || ', or keep it only if it carries a distinct meaning.',
           jsonb_build_object('contained_in', b.name), 35
      FROM contained c
      JOIN public.custom_value_sets a ON a.id = c.a_id
      JOIN public.custom_value_sets b ON b.id = c.b_id
    ON CONFLICT (fingerprint) DO UPDATE
      SET last_seen_at = now(),
          status = CASE WHEN value_set_audit_findings.status = 'resolved' THEN 'open' ELSE value_set_audit_findings.status END,
          resolved_at = CASE WHEN value_set_audit_findings.status = 'resolved' THEN NULL ELSE value_set_audit_findings.resolved_at END
    RETURNING fingerprint
  ) INSERT INTO _vsa_seen SELECT fingerprint FROM ins;
  GET DIAGNOSTICS n_subset = ROW_COUNT;

  -- anything open that the audit no longer sees has fixed itself
  UPDATE public.value_set_audit_findings f
     SET status = 'resolved', resolved_at = now()
   WHERE f.status = 'open'
     AND f.kind IN ('unbound_matches_data', 'inert_binding', 'subset_duplicate')
     AND NOT EXISTS (SELECT 1 FROM _vsa_seen s WHERE s.fingerprint = f.fingerprint);
  GET DIAGNOSTICS n_resolved = ROW_COUNT;

  RETURN jsonb_build_object('unbound_matches_data', n_unbound, 'inert_binding', n_inert,
                            'subset_duplicate', n_subset, 'resolved', n_resolved);
END;
$$;
GRANT EXECUTE ON FUNCTION public.refresh_value_set_audit() TO service_role;

-- Close a finding by hand: done (it has been fixed) or dismissed (not needed).
CREATE OR REPLACE FUNCTION public.close_audit_finding(p_id uuid, p_status text, p_actor text, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_status NOT IN ('done', 'dismissed') THEN
    RAISE EXCEPTION 'status must be done or dismissed';
  END IF;
  UPDATE public.value_set_audit_findings
     SET status = p_status, resolved_at = now(),
         note = left(coalesce(p_note, '') || CASE WHEN p_note IS NULL THEN '' ELSE ' ' END || '(' || p_actor || ')', 500)
   WHERE id = p_id AND status = 'open';
END;
$$;
GRANT EXECUTE ON FUNCTION public.close_audit_finding(uuid, text, text, text) TO anon, authenticated, service_role;

-- The engineering audit of 11 Dec 2026: things only the code shows. Written once; refresh never touches them.
INSERT INTO public.value_set_audit_findings (fingerprint, kind, value_set_name, headline, detail, suggested_action, source, priority)
VALUES
 ('code_wiring|admission-rule-targets', 'code_wiring', 'Admission Diagnosis Coding',
  'Four of five admission rules look for ICD-10 codes the SNOMED sets do not contain',
  'Pneumonia, stroke, hyperlipidemia and atrial fibrillation always return nothing, so admitting these diagnoses is never coded from the sets.',
  'Retarget each rule to a SNOMED code its set holds.', 'Engineering audit 2026-12-11', 90),
 ('code_wiring|cohort-high-acuity-name', 'code_wiring', 'High Acuity ED Presentations',
  'The high-acuity cohort tile always shows 0',
  'It looks the set up by a hyphenated name that does not exist.',
  'Load it through its dependency row.', 'Engineering audit 2026-12-11', 85),
 ('code_wiring|chip-gerd', 'code_wiring', 'Gastroesophageal reflux disease and descendants',
  'Add a chart chip for GERD',
  '22 live condition records match the set.', 'Add it to the condition flags and bind it to Patient Condition Flags.', 'Engineering audit 2026-12-11', 70),
 ('code_wiring|chip-hyperlipidemia-stroke', 'code_wiring', 'SPEHR Hyperlipidemia',
  'Add chart chips for Hyperlipidemia and Ischemic Stroke',
  'Both sets are published and match live conditions (112 and 62 records) but have no chart chip.',
  'Add both to the condition flags and bind them to Patient Condition Flags.', 'Engineering audit 2026-12-11', 70),
 ('code_wiring|data-fixes', 'code_wiring', 'NSAIDs',
  'Two wrong codes and texts: metoprolol maps to meloxicam''s code; a patient text calls cefazolin a penicillin',
  'A metoprolol order coded this way would be treated as an NSAID.', 'Correct the RxNorm map and the patient-facing text.', 'Engineering audit 2026-12-11', 80),
 ('code_wiring|chest-pain-acs-cds', 'code_wiring', 'Chest pain',
  'Chest pain should feed the acute coronary syndrome order set, which never fires',
  'The order set waits on a set named "Acute Coronary Syndrome Presentations", which does not exist, and its watcher reads an old key shape. 158 live condition records match Chest pain.',
  'Point the order-set trigger at Chest pain (findings only) and fix the watcher.', 'Engineering audit 2026-12-11', 75),
 ('code_wiring|stroke-warning-signs', 'code_wiring', 'Slurred speech',
  'Slurred speech and face weakness should raise a stroke-warning alert',
  'The nursing board only matches the word "stroke", so "slurred speech and facial droop" shows as stable. 48 patients have that complaint.',
  'Add a critical alert from Slurred speech and Weakness of face muscles together.', 'Engineering audit 2026-12-11', 75),
 ('code_wiring|rules-3-4-trigger', 'code_wiring', 'Sepsis Indicators',
  'Safety rules 3 and 4 and the order sets only run after an NLP approval',
  'All 287 NLP records are still pending, so these rules have never fired on live data.',
  'Also run them on admission and on new conditions.', 'Engineering audit 2026-12-11', 72),
 ('code_wiring|risk-adjustment-load', 'code_wiring', 'SPEHR Chronic Condition Risk Adjustment Diagnoses',
  'The risk-adjustment set is never loaded by billing',
  'Billing filters on a tag the set does not carry. Wiring it will add risk-adjustment lines to invoices, so confirm that is wanted.',
  'Load it through its dependency row.', 'Engineering audit 2026-12-11', 60),
 ('code_wiring|rule2-symmetry', 'code_wiring', 'Anticoagulants',
  'An NSAID ordered for an already-anticoagulated patient raises no alert',
  'Rule 2 only fires when the new order is an anticoagulant, and does not filter out rejected orders. 20 patients have both; 3 alerts exist.',
  'Make the rule symmetric and filter by order status.', 'Engineering audit 2026-12-11', 88),
 ('code_wiring|sweep-reorder-rejected-drug', 'code_wiring', 'Penicillin Class Drugs',
  'The safety sweep can re-create a rejected drug for pharmacy',
  'When a rejected order is not recognised as penicillin, a cephalosporin or a sulfa drug, the sweep re-creates the same drug. Its penicillin test is a short word list.',
  'Replace the word list with membership in Penicillin Class Drugs and Anticoagulants, and never re-create a rejected drug.', 'Engineering audit 2026-12-11', 92),
 ('code_wiring|allergen-pair-rule1', 'code_wiring', 'SPEHR Penicillin and Beta Lactam Allergens',
  'The penicillin allergen set is not used by the allergy rule; an NSAID allergy cannot fire',
  'Rule 1 matches by set name and needs the allergy to carry an RxNorm code.',
  'Add an allergen-set plus drug-set path to the allergy rule.', 'Engineering audit 2026-12-11', 78),
 ('code_wiring|infection-workup-fever', 'code_wiring', 'Fever',
  'Fever should trigger the infection-workup suggestion',
  'The trigger holds only two hardcoded codes; the common fever codes are in the set. 79 live records match.',
  'Use the Fever set, limited to findings.', 'Engineering audit 2026-12-11', 55),
 ('code_wiring|hrrp-copd-cap', 'code_wiring', 'COPD',
  'Flag COPD and pneumonia admissions for readmission-risk planning',
  'Both sets are published and match live conditions.', 'Group the two sets and flag matching admissions.', 'Engineering audit 2026-12-11', 50),
 ('code_wiring|ct-contrast-cpt', 'code_wiring', 'SPEHR CT Abdomen and Pelvis',
  'CT abdomen and pelvis is billed under two different CPT codes',
  'Billing uses 74176 while an auto-coding function writes 74177, and the report text says "with contrast".',
  'Add a contrast field to the order and pick the CPT from the set by it.', 'Engineering audit 2026-12-11', 45),
 ('code_wiring|inpatient-only-no-class', 'code_wiring', 'SPEHR Inpatient Only Procedures (Starter Set)',
  'No procedure in the data matches the inpatient-only set, and the app has no admission class',
  'There is nothing for it to act on until planned procedures and an observation-versus-inpatient status exist.',
  'Retire it, or add planned procedures and an admission class.', 'Engineering audit 2026-12-11', 40)
ON CONFLICT (fingerprint) DO NOTHING;

NOTIFY pgrst, 'reload schema';
