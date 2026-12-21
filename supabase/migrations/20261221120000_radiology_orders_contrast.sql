-- Contrast flag on radiology orders, so CT abdomen/pelvis bills the right CPT.
--
-- Billing (composeCharges / lookupImagingCpt in src/lib/billing-pricing.ts)
-- billed every CT abdomen/pelvis as CPT 74176 ("without contrast") although
-- every live report says "with intravenous and oral contrast" (CPT 74177).
-- The order had no place to record contrast; the technique only lived in
-- report_text. This migration:
--   1. adds a nullable boolean radiology_orders.contrast (NULL = not stated);
--   2. adds public.radiology_text_contrast(text), the same text rules the
--      app uses when the flag is NULL (deriveContrastFromText in
--      billing-pricing.ts — keep the two in step);
--   3. backfills the flag on existing CT abdomen/pelvis orders from
--      exam_type / report_text / impression (true = with contrast, false =
--      without / non-contrast, left NULL when the text says neither);
--   4. makes auto_report_pending_radiology_orders() set the flag the same way
--      when it releases a CT abdomen/pelvis report (built from the live
--      definition; the only change is the `contrast = ...` assignment and
--      selecting snomed_code / contrast in the loop).
-- Idempotent: safe to run more than once.

ALTER TABLE public.radiology_orders ADD COLUMN IF NOT EXISTS contrast boolean;

COMMENT ON COLUMN public.radiology_orders.contrast IS
  'Whether the study used (IV) contrast: true = with, false = without, NULL = not stated. Picks CT abdomen/pelvis CPT 74177 (with) vs 74176 (without) on the invoice.';

-- true  : "with contrast", "with IV/intravenous ... contrast", "IV/intravenous
--         contrast" or "contrast-enhanced", and no negative mention
-- false : "without (IV/oral) contrast", "non-contrast", "no (IV/oral) contrast"
-- NULL  : neither
CREATE OR REPLACE FUNCTION public.radiology_text_contrast(_text text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN _text IS NULL OR _text = '' THEN NULL
    WHEN _text ~* '\y(without\s+((iv|intravenous|oral)\s+)?contrast|non[- ]?contrast|no\s+((iv|intravenous|oral)\s+)?contrast)\y' THEN false
    WHEN _text ~* '\y(with\s+((iv|intravenous)\y[^.;\n]{0,30})?contrast|(iv|intravenous)\s+contrast|contrast[- ]enhanced)\y' THEN true
    ELSE NULL
  END
$$;

COMMENT ON FUNCTION public.radiology_text_contrast(text) IS
  'Contrast state stated by radiology free text (true/false/NULL). Mirrors deriveContrastFromText in src/lib/billing-pricing.ts.';

-- Backfill existing CT abdomen/pelvis orders (SNOMED 169071000 or a
-- "CT Abd..." exam name) whose flag is not set yet.
UPDATE public.radiology_orders
   SET contrast = public.radiology_text_contrast(concat_ws(E'\n', exam_type, report_text, impression))
 WHERE contrast IS NULL
   AND (snomed_code = '169071000' OR exam_type ~* 'ct\s*abd')
   AND public.radiology_text_contrast(concat_ws(E'\n', exam_type, report_text, impression)) IS NOT NULL;

-- Auto-report job: also record the contrast state of the report it releases
-- for CT abdomen/pelvis orders that have no flag yet.
CREATE OR REPLACE FUNCTION public.auto_report_pending_radiology_orders()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r RECORD;
  v_reader text;
  v_impression text;
  v_report text;
  automation_on boolean;
BEGIN
  SELECT COALESCE(automation_enabled, true) INTO automation_on FROM public.system_settings WHERE id = 1;
  IF automation_on IS NULL THEN automation_on := true; END IF;
  IF NOT automation_on THEN RETURN; END IF;

  FOR r IN
    SELECT id, patient_mrn, facility_name, exam_type, modality, body_part, clinical_indication,
           pending_report, pending_impression, snomed_code, contrast
      FROM public.radiology_orders
     WHERE status IN ('ordered', 'Ordered', 'ORDERED', 'pending', 'Pending', 'PENDING')
       AND resulted_at IS NULL
       AND ordered_at < now() - interval '2 minutes'
     ORDER BY ordered_at ASC
     LIMIT 25
  LOOP
    v_reader := public.radiologist_of_record(r.facility_name, COALESCE(r.patient_mrn, '') || '|' || COALESCE(r.exam_type, ''));
    IF r.pending_report IS NOT NULL AND r.pending_report <> '' THEN
      v_report := r.pending_report;
      v_impression := COALESCE(NULLIF(r.pending_impression, ''), 'See report.');
    ELSE
      v_impression := 'No acute ' || LOWER(COALESCE(r.body_part, 'imaging')) || ' abnormality.';
      v_report := 'EXAM: ' || COALESCE(r.exam_type, 'Imaging study') || E'\n'
        || 'CLINICAL INDICATION: ' || COALESCE(NULLIF(r.clinical_indication, ''), 'Not provided.') || E'\n'
        || 'COMPARISON: None available.' || E'\n\n'
        || E'FINDINGS:\nNo acute abnormality is identified within the imaged field of view. No fracture, mass effect or acute inflammatory change.' || E'\n\n'
        || E'IMPRESSION:\n' || v_impression;
    END IF;
    v_report := v_report || E'\n\n'
      || 'Electronically signed by ' || v_reader || ', Radiology, ' || COALESCE(r.facility_name, '') || E'\n'
      || 'Report released ' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC';

    UPDATE public.radiology_orders
       SET status = 'Reported',
           resulted_at = now(),
           reported_by = v_reader,
           impression = COALESCE(NULLIF(impression, ''), v_impression),
           report_text = COALESCE(NULLIF(report_text, ''), v_report),
           contrast = CASE
             WHEN r.contrast IS NULL
              AND (r.snomed_code = '169071000' OR r.exam_type ~* 'ct\s*abd')
             THEN public.radiology_text_contrast(concat_ws(E'\n', r.exam_type, v_report, v_impression))
             ELSE contrast
           END,
           updated_at = now()
     WHERE id = r.id;
  END LOOP;
END $function$;
