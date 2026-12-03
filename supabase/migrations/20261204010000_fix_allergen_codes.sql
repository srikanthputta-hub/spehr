-- Allergen code repair: terminologist sign-off (SNOMED CT International 20260701).
--
-- Every replacement below was looked up on tx.fhir.org (CodeSystem/$lookup, International
-- module 900000000000207008) and confirmed ACTIVE with the stated display on 2026-12-03.
--
-- Defects fixed on real rows in public.allergies (counts at time of writing):
--   373270004 -> 764146007   penicillin   119  (373270004 "Penicillin antibacterial" is INACTIVE)
--   387033004 -> 372788003   sulfa         90  (387033004 does not exist in SNOMED CT)
--   416897008 -> 372788003   sulfa         21  (416897008 is a TNF-alpha inhibitor product)
--   319898004 -> 387494007   codeine       26  (319898004 does not exist)
--   373492002 -> 373529000   morphine      31  (373492002 is Fentanyl)
-- "sulfa" is coded to 372788003 "Sulfonamide antibacterial": a charted "sulfa allergy" is, in
-- practice, to sulfonamide antibiotics (e.g. sulfamethoxazole); the broad 387406002 "Sulfonamide"
-- class would also match non-antibiotic sulfonamides and over-alert.
--
-- The two demo-admission generators kept seeding the bad penicillin/sulfa codes, so their live
-- definitions are patched in place (literal replacement of the code, nothing else).
--
-- ROLLBACK: the row updates are reversible only per source code (sulfa rows merge two old codes):
--   UPDATE public.allergies SET substance_snomed='319898004' WHERE lower(substance)='codeine'  AND substance_snomed='387494007';
--   UPDATE public.allergies SET substance_snomed='373492002' WHERE lower(substance)='morphine' AND substance_snomed='373529000';
--   (penicillin/sulfa: re-run with the old codes if ever needed; the old codes were invalid.)
--   Functions: re-run 20260925173958_auto_accept_and_readmit.sql / 20260710231859_*.sql definitions.

BEGIN;

-- 1. Rows -------------------------------------------------------------------------
UPDATE public.allergies SET substance_snomed = '764146007'
 WHERE lower(btrim(substance)) = 'penicillin' AND substance_snomed = '373270004';
UPDATE public.allergies SET substance_snomed = '372788003'
 WHERE lower(btrim(substance)) = 'sulfa' AND substance_snomed IN ('387033004', '416897008');
UPDATE public.allergies SET substance_snomed = '387494007'
 WHERE lower(btrim(substance)) = 'codeine' AND substance_snomed = '319898004';
UPDATE public.allergies SET substance_snomed = '373529000'
 WHERE lower(btrim(substance)) = 'morphine' AND substance_snomed = '373492002';

-- 2. Generators: patch the literal codes in the two live demo-admission functions ----
DO $fix$
DECLARE
  r   record;
  def text;
  new text;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('auto_admit_ghost_patient', 'admit_patient_from_appointment')
  LOOP
    def := pg_get_functiondef(r.oid);
    new := replace(replace(def, '''387033004''', '''372788003'''), '''373270004''', '''764146007''');
    IF new <> def THEN
      EXECUTE new;
    END IF;
  END LOOP;
END
$fix$;

COMMIT;
