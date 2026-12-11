-- Chart chips for three more published sets (GERD, Hyperlipidemia, Ischemic Stroke), found unused by the usage audit.
INSERT INTO public.value_set_dependencies
  (consumer, consumer_file, value_set_id, value_set_name, lookup_mode, required, purpose)
SELECT 'Patient Condition Flags', 'src/lib/condition-flags.ts', v.id, v.name, 'by_name', false,
       'Chronic-condition chips on the patient chart'
  FROM public.custom_value_sets v
 WHERE v.status = 'published'
   AND v.name IN ('Gastroesophageal reflux disease and descendants', 'SPEHR Hyperlipidemia', 'SPEHR Ischemic Stroke')
   AND NOT EXISTS (
     SELECT 1 FROM public.value_set_dependencies d
      WHERE d.consumer = 'Patient Condition Flags' AND d.value_set_id = v.id);
