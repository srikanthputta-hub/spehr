-- Lab LOINC fixes.
--
-- 1. resolve_simulated_lab_result(text), copied from the live definition with two codes changed:
--      Serum Lactate      2519-9  -> 2524-7  (2519-9 fails the LOINC check digit: no such code)
--      Arterial Blood Gas 11558-4 -> 2744-1  (11558-4 is "pH of Blood"; "pH of Arterial blood" is 2744-1)
-- 2. Existing lab_orders / lab_results rows with a wrong code for their test:
--      Lactate 2519-9 / 2532-0 -> 2524-7  (2532-0 is lactate dehydrogenase, a different test)
--      PT/INR  5902-2 -> 6301-6  (5902-2 is prothrombin time in seconds; these rows hold an INR, ref 0.9-1.2)
--    2532-0 and 5902-2 are real codes, so those updates also require the test name.
--    Rows at the time of writing (2026-12-22): Lactate 1 order + 1 result, PT/INR 3 orders + 3 results.
-- Safe to run again.

CREATE OR REPLACE FUNCTION public.resolve_simulated_lab_result(p_test_type text)
 RETURNS TABLE(loinc_code text, loinc_display text, analyte text, value_num numeric, unit text, flag text, reference_range text)
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
BEGIN
  IF p_test_type = 'CBC Pack' THEN
    RETURN QUERY SELECT '6690-2', 'WBC count', 'WBC', 7.2::numeric, 'k/uL', 'NORMAL', '4.5–11.0';
  ELSIF p_test_type = 'Metabolic Panel CMP' THEN
    RETURN QUERY SELECT '2345-7', 'Glucose', 'Glucose', 98::numeric, 'mg/dL', 'NORMAL', '70–110';
  ELSIF p_test_type = 'Arterial Blood Gas' THEN
    RETURN QUERY SELECT '2744-1', 'pH of Arterial blood', 'pH', 7.40::numeric, '', 'NORMAL', '7.35–7.45';
  ELSIF p_test_type = 'Cardiac Troponin' THEN
    RETURN QUERY SELECT '10839-9', 'Troponin I cardiac', 'Troponin I', 0.02::numeric, 'ng/mL', 'NORMAL', '<0.04';
  ELSIF p_test_type = 'Serum Lactate' THEN
    RETURN QUERY SELECT '2524-7', 'Lactate', 'Lactate', 1.4::numeric, 'mmol/L', 'NORMAL', '0.5–2.2';
  ELSE
    RETURN QUERY SELECT NULL::text, NULL::text, NULL::text, NULL::numeric, NULL::text, NULL::text, NULL::text;
  END IF;
END;
$function$;

UPDATE public.lab_orders  SET loinc_code = '2524-7' WHERE loinc_code = '2519-9';
UPDATE public.lab_results SET loinc_code = '2524-7' WHERE loinc_code = '2519-9';

UPDATE public.lab_orders  SET loinc_code = '2524-7' WHERE loinc_code = '2532-0' AND test_type = 'Lactate';
UPDATE public.lab_results SET loinc_code = '2524-7' WHERE loinc_code = '2532-0' AND test_name = 'Lactate';

UPDATE public.lab_orders  SET loinc_code = '6301-6' WHERE loinc_code = '5902-2' AND test_type = 'PT/INR';
UPDATE public.lab_results SET loinc_code = '6301-6' WHERE loinc_code = '5902-2' AND test_name = 'PT/INR';
