-- Fix coded-data defects found by the SPEHR terminology audit (Phase 0).
--
-- ADDITIVE + IDEMPOTENT + TRANSACTIONAL. Every UPDATE/move below writes
-- before/after rows into public.data_fix_log in the same statement, so a
-- failed statement leaves neither a data change nor a missing log row.
-- Re-running the file is a no-op (every change is guarded by a predicate that
-- the change itself falsifies; CREATE ... IF NOT EXISTS; INSERT ... ON CONFLICT).
--
-- EXPECTED ROW COUNTS (measured with SELECT against project qxyvmvtecnnwqeqaouzh
-- on 2026-12-03 ~13:30Z; the live data churns a little, e.g. cefazolin rows were
-- 21 and then 20 within the same hour, so treat these as "about", and compare
-- against data_fix_log after applying):
--   1. allergies   : substance 'Cefazolin' coded 764146007 (Penicillin) -> 387470007 : 20 rows
--   2. lab_results : loinc_code/loinc_display backfilled from the matching order  : 112 of 112
--                    (all 112 have exactly 1 matching lab_orders row; 0 stay NULL)
--   3. conditions  : GERD rows coded K21.0 "with esophagitis" -> K21.9             : 8 rows
--   4. medical_terminology -> medical_terminology_quarantine
--                    LOINC-labelled LP/LA/MTHU rows: 77 ; VSAC OID rows: 5 ; total 82
--                    (medical_terminology 315 -> 233 rows)
--   data_fix_log rows written (approx): 20 + 224 + 16 + 82 = 342
-- NOT changed here (report only, see PR): vitals.loinc_code comma strings,
-- the 23 valid-shaped LOINC rows labelled "Comprehensive metabolic panel",
-- allergies coded 373270004 / 387033004 / 416897008 / 373492002.
--
-- SIDE EFFECTS: UPDATEs fire trg_touch_updated_at, so updated_at moves on the
-- touched rows. fhir-outbound-poll / useBackgroundFhirSync scan on updated_at,
-- so the FHIR bundles of the affected patients are re-pushed with the corrected
-- codes (this is the intended propagation).
--
-- ROLLBACK (run in one transaction; every row is identified by the reason tag
-- '[coded-data-2026-12-03]' in data_fix_log):
--   -- 1. allergies
--   UPDATE public.allergies a SET substance_snomed = l.old_value
--     FROM public.data_fix_log l
--    WHERE l.table_name='allergies' AND l.column_name='substance_snomed'
--      AND l.reason LIKE '[coded-data-2026-12-03]%' AND a.id::text = l.row_key
--      AND a.substance_snomed = l.new_value;
--   -- 2. lab_results (old values were NULL)
--   UPDATE public.lab_results r SET loinc_code = NULL, loinc_display = NULL
--     FROM public.data_fix_log l
--    WHERE l.table_name='lab_results' AND l.column_name='loinc_code'
--      AND l.reason LIKE '[coded-data-2026-12-03]%' AND r.id::text = l.row_key;
--   -- 3. conditions
--   UPDATE public.conditions c SET icd10_code = lc.old_value, icd10_display = ld.old_value
--     FROM public.data_fix_log lc, public.data_fix_log ld
--    WHERE lc.table_name='conditions' AND lc.column_name='icd10_code'
--      AND ld.table_name='conditions' AND ld.column_name='icd10_display'
--      AND lc.row_key = ld.row_key AND lc.reason LIKE '[coded-data-2026-12-03]%'
--      AND ld.reason LIKE '[coded-data-2026-12-03]%' AND c.id::text = lc.row_key;
--   -- 4. medical_terminology
--   INSERT INTO public.medical_terminology
--     (id, code_system, code, display, category, description, status, created_at,
--      updated_at, created_by_type, author_id)
--   SELECT id, code_system, code, display, category, description, status, created_at,
--          updated_at, created_by_type, author_id
--     FROM public.medical_terminology_quarantine
--    WHERE reason LIKE '[coded-data-2026-12-03]%'
--   ON CONFLICT DO NOTHING;
--   DELETE FROM public.medical_terminology_quarantine
--    WHERE reason LIKE '[coded-data-2026-12-03]%'
--      AND id IN (SELECT id FROM public.medical_terminology);
--   -- (Optionally DELETE the data_fix_log rows with that tag afterwards, and
--   --  DROP TABLE the two new tables if they are empty.)

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Audit table for data corrections. Locked down: RLS on, no policies, so only
--    the service role / migration owner can read or write it (anon and
--    authenticated cannot, unlike medical_terminology which is world-writable).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.data_fix_log (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  table_name  text        NOT NULL,
  row_key     text        NOT NULL,
  column_name text        NOT NULL,
  old_value   text,
  new_value   text,
  reason      text        NOT NULL,
  fixed_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_data_fix_log_table_row
  ON public.data_fix_log (table_name, row_key);
ALTER TABLE public.data_fix_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.data_fix_log FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Cefazolin allergies coded as Penicillin (764146007) -> Cefazolin (387470007).
--    387470007 "Cefazolin" validated ACTIVE in SNOMED CT International 20260701
--    (tx.fhir.org $lookup) and is the SNOMED code RxNorm links to RxCUI 2180.
--    Only exact substance = 'cefazolin' rows are touched; Penicillin rows are not.
-- ---------------------------------------------------------------------------
WITH tgt AS (
  SELECT id, substance_snomed AS old_snomed
    FROM public.allergies
   WHERE lower(btrim(substance)) = 'cefazolin'
     AND substance_snomed = '764146007'
     FOR UPDATE
), upd AS (
  UPDATE public.allergies a
     SET substance_snomed = '387470007'
    FROM tgt
   WHERE a.id = tgt.id
  RETURNING a.id, tgt.old_snomed, a.substance_snomed AS new_snomed
)
INSERT INTO public.data_fix_log (table_name, row_key, column_name, old_value, new_value, reason)
SELECT 'allergies', id::text, 'substance_snomed', old_snomed, new_snomed,
       '[coded-data-2026-12-03] Cefazolin allergy was coded as Penicillin 764146007; now Cefazolin 387470007 (validated active, SNOMED Intl 20260701)'
  FROM upd;

-- ---------------------------------------------------------------------------
-- 2. lab_results.loinc_code backfill from the matching lab_orders row.
--    There is no FK; results and orders join on (mrn = patient_mrn, test_name =
--    test_type, case/space-insensitive). Backfill ONLY when every matching order
--    that has a LOINC carries the SAME single code (unambiguous). Results with no
--    matching order, or whose matching orders disagree, stay NULL.
-- ---------------------------------------------------------------------------
WITH cand AS (
  SELECT r.id,
         r.loinc_code    AS old_code,
         r.loinc_display AS old_display,
         o.code          AS new_code,
         o.display       AS new_display
    FROM public.lab_results r
    CROSS JOIN LATERAL (
      SELECT min(lo.loinc_code)    AS code,
             min(lo.loinc_display) AS display,
             count(DISTINCT lo.loinc_code) AS n_codes
        FROM public.lab_orders lo
       WHERE lo.patient_mrn = r.mrn
         AND lower(btrim(lo.test_type)) = lower(btrim(r.test_name))
         AND lo.loinc_code IS NOT NULL
    ) o
   WHERE r.loinc_code IS NULL
     AND o.n_codes = 1
), upd AS (
  UPDATE public.lab_results r
     SET loinc_code    = c.new_code,
         loinc_display = COALESCE(r.loinc_display, c.new_display)
    FROM cand c
   WHERE r.id = c.id
     AND r.loinc_code IS NULL
  RETURNING r.id, c.old_code, c.old_display, r.loinc_code AS new_code, r.loinc_display AS new_display
)
INSERT INTO public.data_fix_log (table_name, row_key, column_name, old_value, new_value, reason)
SELECT 'lab_results', id::text, 'loinc_code', old_code, new_code,
       '[coded-data-2026-12-03] lab_results.loinc_code backfilled from the unambiguous matching lab_orders LOINC'
  FROM upd
UNION ALL
SELECT 'lab_results', id::text, 'loinc_display', old_display, new_display,
       '[coded-data-2026-12-03] lab_results.loinc_display backfilled from the unambiguous matching lab_orders row'
  FROM upd;

-- ---------------------------------------------------------------------------
-- 3. GERD conditions mislabelled/miscoded as K21.0 "GERD with esophagitis".
--    The "GERD" PMH alias (src/lib/pmh-map.ts) wrote K21.0 for any patient whose
--    history merely says GERD. K21.0 is a non-billable parent code (FY2021+) and
--    asserts esophagitis; K21.9 "Gastro-esophageal reflux disease without
--    esophagitis" is the billable default and what the other 26 GERD rows carry.
--    Scope is limited to the PMH-derived GERD rows (SNOMED 235595009, nlp-stream-b).
-- ---------------------------------------------------------------------------
WITH tgt AS (
  SELECT id, icd10_code AS old_code, icd10_display AS old_display
    FROM public.conditions
   WHERE icd10_code = 'K21.0'
     AND icd10_display = 'GERD with esophagitis'
     AND snomed_code = '235595009'
     AND coding_source = 'nlp-stream-b'
     FOR UPDATE
), upd AS (
  UPDATE public.conditions c
     SET icd10_code    = 'K21.9',
         icd10_display = 'Gastro-esophageal reflux disease without esophagitis'
    FROM tgt
   WHERE c.id = tgt.id
  RETURNING c.id, tgt.old_code, tgt.old_display, c.icd10_code AS new_code, c.icd10_display AS new_display
)
INSERT INTO public.data_fix_log (table_name, row_key, column_name, old_value, new_value, reason)
SELECT 'conditions', id::text, 'icd10_code', old_code, new_code,
       '[coded-data-2026-12-03] PMH-derived GERD coded K21.0 (non-billable, asserts esophagitis); now K21.9'
  FROM upd
UNION ALL
SELECT 'conditions', id::text, 'icd10_display', old_display, new_display,
       '[coded-data-2026-12-03] PMH-derived GERD display "with esophagitis" corrected to "without esophagitis"'
  FROM upd;

-- ---------------------------------------------------------------------------
-- 4. Quarantine malformed medical_terminology rows (moved, not destroyed).
--    (a) code_system 'LOINC' whose code is not a LOINC observation code
--        (^[0-9]{1,7}-[0-9]$): LOINC part LP*, answer LA*, UMLS MTHU* codes, all
--        wrongly displayed as "Comprehensive metabolic panel".
--    (b) code_system 'VSAC' rows: value-set OIDs stored as if they were codes.
--    Nothing in the app looks these rows up by code (see PR); no FKs reference
--    medical_terminology; no lab_orders/lab_results/vitals row uses these codes.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.medical_terminology_quarantine (
  LIKE public.medical_terminology INCLUDING DEFAULTS,
  quarantined_at timestamptz NOT NULL DEFAULT now(),
  reason         text        NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS medical_terminology_quarantine_id_key
  ON public.medical_terminology_quarantine (id);
ALTER TABLE public.medical_terminology_quarantine ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.medical_terminology_quarantine FROM anon, authenticated;

WITH moved AS (
  DELETE FROM public.medical_terminology m
   WHERE (m.code_system = 'LOINC' AND m.code !~ '^[0-9]{1,7}-[0-9]$')
      OR  m.code_system = 'VSAC'
  RETURNING m.*
), q AS (
  INSERT INTO public.medical_terminology_quarantine
         (id, code_system, code, display, category, description, status,
          created_at, updated_at, created_by_type, author_id, reason)
  SELECT id, code_system, code, display, category, description, status,
         created_at, updated_at, created_by_type, author_id,
         CASE WHEN code_system = 'VSAC'
              THEN '[coded-data-2026-12-03] VSAC value-set OID stored as a code'
              ELSE '[coded-data-2026-12-03] labelled LOINC but code is not a LOINC observation code (LP/LA/MTHU); display wrongly "Comprehensive metabolic panel"'
         END
    FROM moved
  ON CONFLICT (id) DO NOTHING
  RETURNING id
)
INSERT INTO public.data_fix_log (table_name, row_key, column_name, old_value, new_value, reason)
SELECT 'medical_terminology', moved.id::text, 'row',
       moved.code_system || ':' || moved.code || ' | ' || coalesce(moved.display, ''),
       'moved to medical_terminology_quarantine',
       '[coded-data-2026-12-03] malformed terminology row quarantined (' || moved.code_system || ')'
  FROM moved;

COMMIT;
