-- Admission Diagnosis Coding declared a need for "Hypertension" but was never
-- linked to the published set of that name (which Patient Condition Flags
-- already uses). Link it so the admission lookup can resolve it.
UPDATE public.value_set_dependencies d
   SET value_set_id = v.id
  FROM public.custom_value_sets v
 WHERE d.consumer = 'Admission Diagnosis Coding'
   AND d.value_set_name = 'Hypertension'
   AND d.value_set_id IS NULL
   AND v.name = 'Hypertension'
   AND v.status = 'published';
