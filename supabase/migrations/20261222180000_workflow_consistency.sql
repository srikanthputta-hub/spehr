-- Every simulated lab row carries a LOINC code (QA finding B-021).
--
-- 1. resolve_lab_loinc(name): LOINC code and name for a lab test name, the same ordered list as LAB_LOINC in
--    src/lib/lab-loinc-map.ts (the first matching pattern wins). src/lib/workflow-consistency.db.test.ts fails when the
--    two lists differ. Lactate stays 2524-7 and INR / "PT/INR" stay 6301-6 (migration 20261222140000).
-- 2. stamp_lab_loinc(): BEFORE INSERT / UPDATE trigger on lab_orders and lab_results that fills an empty loinc_code
--    from the test name. A code that is already there is never changed; a name the list does not know stays uncoded.
-- 3. Fills the rows that are still uncoded.
--
-- resolve_simulated_lab_result() is left as it is on purpose. Every test it answers already has a code, and answering
-- more names there would make sweep_stalled_clinical_orders() write fixed normal results before
-- generate_admission_workup() has written the simulated ones.
-- Safe to run again.

CREATE OR REPLACE FUNCTION public.resolve_lab_loinc(p_name text)
 RETURNS TABLE(loinc_code text, loinc_display text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT m.code, m.display
    FROM (VALUES
    (1, '(hs|high[- ]sensitivity)[- ]*(cardiac\s*)?troponin\s*t|troponin\s*t\W*(hs|high)', '67151-1', 'Troponin T cardiac, high sensitivity'),
    (2, '(hs|high[- ]sensitivity)[- ]*(cardiac\s*)?troponin|troponin\s*i\W*(hs|high)', '89579-7', 'Troponin I cardiac, high sensitivity'),
    (3, 'troponin\s*t\y', '6598-7', 'Troponin T cardiac'),
    (4, 'troponin', '10839-9', 'Troponin I cardiac'),
    (5, 'ck[- ]?mb|creatine\s*kinase[- ]*mb', '13969-1', 'CK-MB'),
    (6, 'creatine\s*kinase\y|\yck\y|\ycpk\y', '2157-6', 'Creatine kinase'),
    (7, '\ybnp\y', '30934-4', 'BNP'),
    (8, '\ycbc\y|complete\s*blood\s*count', '58410-2', 'CBC panel - Blood by automated count'),
    (9, '\ycmp\y|comprehensive\s*metabolic', '24323-8', 'Comprehensive metabolic panel'),
    (10, '\ybmp\y|basic\s*metabolic', '51990-0', 'Basic metabolic panel - Blood'),
    (11, '\yabg\y|arterial\s*blood\s*gas', '24336-0', 'Gas panel - Arterial blood'),
    (12, 'lipid\s*(panel|profile)', '24331-1', 'Lipid panel'),
    (13, '(hepatic|liver)\s*(function|panel)|\ylfts?\y', '24325-3', 'Hepatic function panel'),
    (14, 'urinalysis', '24356-8', 'Urinalysis complete panel'),
    (15, 'blood\s*culture', '600-7', 'Blood culture'),
    (16, 'urine\s*culture', '630-4', 'Urine culture'),
    (17, 'a1c\y', '4548-4', 'Hemoglobin A1c'),
    (18, 'urine\s*wbc', '5821-4', 'Urine WBC'),
    (19, 'synovial\s*(fluid\s*)?wbc', '26469-7', 'Synovial Fluid WBC'),
    (20, 'urine\s*(sg\y|specific\s*gravity)', '5811-5', 'Urine specific gravity'),
    (21, 'urine\s*ph\y', '5803-2', 'Urine pH'),
    (22, 'leukocyte\s*esterase', '5799-2', 'Urine leukocyte esterase'),
    (23, 'urine\s*nitrites?', '5802-4', 'Urine nitrite'),
    (24, 'arterial\s*ph\y|^ph$', '2744-1', 'Arterial pH'),
    (25, '\ypa?co2\y', '2019-8', 'Arterial pCO2'),
    (26, '\ypa?o2\y', '2703-7', 'Arterial pO2'),
    (27, 'arterial\s*(bicarbonate|hco3)|^hco3$', '1960-4', 'Arterial bicarbonate'),
    (28, 'arterial\s*o2\s*sat|\ysao2\y', '2708-6', 'Arterial O2 saturation'),
    (29, 'hemoglobin|hgb\y', '718-7', 'Hemoglobin'),
    (30, '\ywbc\y|white blood', '6690-2', 'WBC count'),
    (31, 'neutrophil|\yanc\y', '751-8', 'Neutrophils, absolute'),
    (32, 'creatinine', '2160-0', 'Creatinine'),
    (33, 'glucose', '2345-7', 'Glucose'),
    (34, 'sodium|\yna\y', '2951-2', 'Sodium'),
    (35, 'potassium|\yk\y', '2823-3', 'Potassium'),
    (36, 'magnesium', '19123-9', 'Magnesium'),
    (37, 'phosph(ate|orus)', '2777-1', 'Phosphate'),
    (38, '\yinr\y', '6301-6', 'INR'),
    (39, '\ya?ptt\y|partial\s*thromboplastin', '14979-9', 'aPTT'),
    (40, '\ypt\y|prothrombin\s*time', '5902-2', 'Prothrombin time'),
    (41, 'fibrinogen', '3255-7', 'Fibrinogen'),
    (42, 'd[-\s]?dimer', '48065-7', 'D-dimer'),
    (43, 'lactate\s*dehydrogenase|\yldh\y', '14804-9', 'Lactate dehydrogenase'),
    (44, 'lactate|lactic\s*acid', '2524-7', 'Lactate'),
    (45, 'procalcitonin', '33959-8', 'Procalcitonin'),
    (46, 'c[- ]?reactive\s*protein|\ycrp\y', '1988-5', 'C-reactive protein'),
    (47, '\yesr\y|sedimentation\s*rate', '4537-7', 'ESR'),
    (48, '\ylipase\y', '3040-3', 'Lipase'),
    (49, '\yamylase\y', '1798-8', 'Amylase'),
    (50, 'hematocrit|\yhct\y', '4544-3', 'Hematocrit'),
    (51, 'platelet', '777-3', 'Platelet count'),
    (52, 'chloride', '2075-0', 'Chloride'),
    (53, 'bicarbonate|\yco2\y', '2028-9', 'Bicarbonate (CO2)'),
    (54, '\ybun\y|urea nitrogen', '3094-0', 'Blood urea nitrogen'),
    (55, 'ioni[sz]ed\s*calcium|calcium,?\s*ioni[sz]ed', '1995-0', 'Ionized calcium'),
    (56, '\ycalcium\y', '17861-6', 'Calcium'),
    (57, '\yalt\y|alanine\s*(amino)?transaminase|alanine\s*aminotransferase', '1742-6', 'ALT'),
    (58, '\yast\y|aspartate\s*(amino)?transaminase|aspartate\s*aminotransferase', '1920-8', 'AST'),
    (59, 'alkaline\s*phosphatase|\yalp\y', '6768-6', 'Alkaline phosphatase'),
    (60, 'direct\s*bilirubin', '1968-7', 'Direct bilirubin'),
    (61, 'bilirubin', '1975-2', 'Total bilirubin'),
    (62, '\yalbumin\y', '1751-7', 'Albumin'),
    (63, 'total\s*protein', '2885-2', 'Total protein'),
    (64, '\yldl\y', '13457-7', 'LDL cholesterol'),
    (65, '\yhdl\y', '2085-9', 'HDL cholesterol'),
    (66, 'triglyceride', '2571-8', 'Triglycerides'),
    (67, 'cholesterol', '2093-3', 'Total cholesterol'),
    (68, '\ytsh\y|thyroid\s*stimulating', '3016-3', 'TSH'),
    (69, 'free\s*t4', '3024-7', 'Free T4'),
    (70, 'acetaminophen', '3298-7', 'Acetaminophen level'),
    (71, 'osmolality', '2692-2', 'Serum osmolality'),
    (72, '\ypsa\y|prostate\s*specific', '2857-1', 'PSA'),
    (73, 'uric\s*acid', '3084-1', 'Uric acid')
    ) AS m(ord, pattern, code, display)
   WHERE btrim(coalesce(p_name, '')) ~* m.pattern
   ORDER BY m.ord
   LIMIT 1
$function$;

COMMENT ON FUNCTION public.resolve_lab_loinc(text) IS
  'LOINC code and name for a lab test name. Mirrors LAB_LOINC in src/lib/lab-loinc-map.ts.';

CREATE OR REPLACE FUNCTION public.stamp_lab_loinc()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  hit record;
BEGIN
  IF btrim(coalesce(NEW.loinc_code, '')) <> '' THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'lab_orders' THEN
    SELECT * INTO hit FROM public.resolve_lab_loinc(NEW.test_type);
  ELSE
    SELECT * INTO hit FROM public.resolve_lab_loinc(NEW.test_name);
  END IF;
  IF hit.loinc_code IS NULL THEN
    RETURN NEW;
  END IF;
  NEW.loinc_code := hit.loinc_code;
  NEW.loinc_display := COALESCE(NULLIF(NEW.loinc_display, ''), hit.loinc_display);
  IF TG_TABLE_NAME = 'lab_orders' THEN
    NEW.coding_source := COALESCE(NEW.coding_source, 'protocol');
    NEW.coded_at := COALESCE(NEW.coded_at, now());
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_stamp_lab_loinc ON public.lab_orders;
CREATE TRIGGER trg_stamp_lab_loinc
  BEFORE INSERT OR UPDATE OF loinc_code, test_type ON public.lab_orders
  FOR EACH ROW EXECUTE FUNCTION public.stamp_lab_loinc();

DROP TRIGGER IF EXISTS trg_stamp_lab_loinc ON public.lab_results;
CREATE TRIGGER trg_stamp_lab_loinc
  BEFORE INSERT OR UPDATE OF loinc_code, test_name ON public.lab_results
  FOR EACH ROW EXECUTE FUNCTION public.stamp_lab_loinc();

-- The trigger does the coding: writing the empty code back is enough.
UPDATE public.lab_orders  SET loinc_code = NULL WHERE btrim(coalesce(loinc_code, '')) = '';
UPDATE public.lab_results SET loinc_code = NULL WHERE btrim(coalesce(loinc_code, '')) = '';
