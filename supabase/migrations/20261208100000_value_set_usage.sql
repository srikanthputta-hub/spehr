-- Put published value sets to work.
--
-- 1. The Safety Alerts Engine asks for "High-Acuity ED Presentations" (rule 3) but the published set is named
--    "High Acuity ED Presentations"; the dependency was never linked, so rule 3 could not fire. Link it.
-- 2. Bind the chronic-condition sets to the chart's condition flags (consumer "Patient Condition Flags").

UPDATE public.value_set_dependencies d
   SET value_set_id = v.id, updated_at = now()
  FROM public.custom_value_sets v
 WHERE d.consumer = 'Safety Alerts Engine'
   AND d.value_set_name = 'High-Acuity ED Presentations'
   AND d.value_set_id IS NULL
   AND v.name = 'High Acuity ED Presentations'
   AND v.status = 'published';

INSERT INTO public.value_set_dependencies
  (consumer, consumer_file, value_set_id, value_set_name, lookup_mode, required, purpose)
SELECT 'Patient Condition Flags', 'src/lib/condition-flags.ts', v.id, v.name, 'by_name', false,
       'Chronic-condition chips on the patient chart'
  FROM public.custom_value_sets v
 WHERE v.status = 'published'
   AND v.name IN ('Hypertension', 'Type 2 diabetes mellitus', 'COPD', 'Coronary arteriosclerosis', 'Atrial Fibrillation')
   AND NOT EXISTS (
     SELECT 1 FROM public.value_set_dependencies d
      WHERE d.consumer = 'Patient Condition Flags' AND d.value_set_id = v.id);
