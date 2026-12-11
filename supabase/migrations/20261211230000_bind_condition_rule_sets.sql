-- Bind the published complaint sets that safety and CDS rules now read.
--   Safety Alerts Engine rule 5 (stroke warning signs): Slurred speech, Weakness of face muscles
--   CDS Order Sets: Chest pain -> ACS order set; Fever -> infection-workup order set (findings only)
INSERT INTO public.value_set_dependencies
  (consumer, consumer_file, value_set_id, value_set_name, lookup_mode, required, purpose)
SELECT x.consumer, x.consumer_file, v.id, v.name, 'by_name', false, x.purpose
  FROM (VALUES
    ('Safety Alerts Engine', 'src/lib/safety-alerts-engine.ts', 'Slurred speech', 'Rule 5: stroke warning sign'),
    ('Safety Alerts Engine', 'src/lib/safety-alerts-engine.ts', 'Weakness of face muscles', 'Rule 5: stroke warning sign'),
    ('CDS Order Sets', 'src/hooks/useCdsSuggestionsWatcher.ts', 'Chest pain', 'ACS order-set trigger (findings only)'),
    ('CDS Order Sets', 'src/hooks/useCdsSuggestionsWatcher.ts', 'Fever', 'Infection-workup order-set trigger (findings only)')
  ) AS x(consumer, consumer_file, set_name, purpose)
  JOIN public.custom_value_sets v ON v.name = x.set_name AND v.status = 'published'
 WHERE NOT EXISTS (
   SELECT 1 FROM public.value_set_dependencies d
    WHERE d.consumer = x.consumer AND d.value_set_id = v.id);
