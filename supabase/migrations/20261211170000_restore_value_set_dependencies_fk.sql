-- Restore the foreign key from value_set_dependencies.value_set_id to
-- custom_value_sets.id.
--
-- Every consumer finds its value sets through a PostgREST embed
-- (custom_value_sets:value_set_id (...)) in loadPublishedValueSetsForConsumer.
-- That embed needs this foreign key. With it missing, the loader got an error,
-- returned an empty list, and no consumer (safety rules 2-4, condition chips,
-- admission coding, consult triggers) ever saw its value sets.
--
-- ON DELETE SET NULL: deleting a value set puts its dependency rows back to
-- "waiting" instead of failing or deleting the consumer's declaration.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.value_set_dependencies'::regclass
      AND conname = 'value_set_dependencies_value_set_id_fkey'
  ) THEN
    -- Detach any row pointing at a value set that no longer exists.
    UPDATE public.value_set_dependencies d
       SET value_set_id = NULL
     WHERE value_set_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.custom_value_sets v WHERE v.id = d.value_set_id);

    ALTER TABLE public.value_set_dependencies
      ADD CONSTRAINT value_set_dependencies_value_set_id_fkey
      FOREIGN KEY (value_set_id) REFERENCES public.custom_value_sets(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS value_set_dependencies_value_set_id_idx
  ON public.value_set_dependencies (value_set_id);

-- Make PostgREST pick up the new relationship straight away.
NOTIFY pgrst, 'reload schema';
