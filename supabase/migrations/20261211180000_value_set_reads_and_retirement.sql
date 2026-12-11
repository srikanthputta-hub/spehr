-- Retire value sets nobody uses.
--
-- 1. value_set_reads: one row per (value set, consumer) recording that the consumer loaded the set to
--    do its job. The Auto Terminologist's dormancy sweep reads it to tell "bound but never read" apart
--    from "in use".
-- 2. record_value_set_reads(): the only way to write it (upsert; count + last read).
-- 3. retire_value_set() / keep_value_set(): the two ways to close a retirement request.
--    A retirement request is only a proposal. The set stays published and keeps serving its consumers
--    until retire_value_set() runs (after the set has been deleted in VSAC).

CREATE TABLE IF NOT EXISTS public.value_set_reads (
  value_set_id uuid NOT NULL REFERENCES public.custom_value_sets(id) ON DELETE CASCADE,
  consumer text NOT NULL,
  read_count bigint NOT NULL DEFAULT 0,
  first_read_at timestamptz NOT NULL DEFAULT now(),
  last_read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (value_set_id, consumer)
);

ALTER TABLE public.value_set_reads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vsr_anon_select ON public.value_set_reads;
CREATE POLICY vsr_anon_select ON public.value_set_reads FOR SELECT TO anon, authenticated USING (true);

CREATE OR REPLACE FUNCTION public.record_value_set_reads(p_consumer text, p_ids uuid[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.value_set_reads (value_set_id, consumer, read_count)
  SELECT v.id, left(p_consumer, 200), 1
    FROM public.custom_value_sets v
   WHERE v.id = ANY (p_ids)
  ON CONFLICT (value_set_id, consumer)
  DO UPDATE SET read_count = public.value_set_reads.read_count + 1, last_read_at = now();
$$;
GRANT EXECUTE ON FUNCTION public.record_value_set_reads(text, uuid[]) TO anon, authenticated, service_role;

-- Reads are only counted from the moment tracking starts, so "never read" is only judged
-- after tracking has been live for the grace period.
ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS value_set_read_tracking_started_at timestamptz;
UPDATE public.system_settings
   SET value_set_read_tracking_started_at = coalesce(value_set_read_tracking_started_at, now())
 WHERE id = 1;

-- Close a retirement request: the set has been deleted in VSAC, so mark it deprecated in SPEHR.
CREATE OR REPLACE FUNCTION public.retire_value_set(p_request_id uuid, p_actor text DEFAULT 'steward')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  req public.terminology_requests%ROWTYPE;
  vs public.custom_value_sets%ROWTYPE;
BEGIN
  SELECT * INTO req FROM public.terminology_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR coalesce(req.request_type, 'create') <> 'deprecate' THEN
    RAISE EXCEPTION 'Not a retirement request';
  END IF;
  IF req.status NOT IN ('pending', 'awaiting_steward', 'drafted') THEN
    RAISE EXCEPTION 'Retirement request is already %', req.status;
  END IF;
  SELECT * INTO vs FROM public.custom_value_sets WHERE id = req.target_value_set_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Value set not found';
  END IF;
  UPDATE public.custom_value_sets
     SET status = 'deprecated',
         updated_at = now(),
         change_history = coalesce(change_history, '[]'::jsonb) || jsonb_build_array(
           jsonb_build_object('at', now(), 'actor', p_actor,
                              'change', 'Retired: deleted in VSAC, deprecated in SPEHR. ' || coalesce(req.justification, '')))
   WHERE id = vs.id;
  -- consumers that pointed at it go back to "waiting"
  UPDATE public.value_set_dependencies SET value_set_id = NULL, updated_at = now() WHERE value_set_id = vs.id;
  UPDATE public.terminology_requests
     SET status = 'resolved', resolved_at = now(), updated_at = now()
   WHERE id = req.id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.retire_value_set(uuid, text) TO anon, authenticated, service_role;

-- Keep the set: the request is closed and the sweep leaves the set alone for 30 days.
CREATE OR REPLACE FUNCTION public.keep_value_set(p_request_id uuid, p_actor text DEFAULT 'steward')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  req public.terminology_requests%ROWTYPE;
BEGIN
  SELECT * INTO req FROM public.terminology_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR coalesce(req.request_type, 'create') <> 'deprecate' THEN
    RAISE EXCEPTION 'Not a retirement request';
  END IF;
  IF req.status NOT IN ('pending', 'awaiting_steward', 'drafted') THEN
    RAISE EXCEPTION 'Retirement request is already %', req.status;
  END IF;
  UPDATE public.terminology_requests
     SET status = 'kept', resolved_at = now(), updated_at = now(),
         quality_gate_notes = 'Kept by ' || p_actor
   WHERE id = req.id;
  UPDATE public.custom_value_sets
     SET change_history = coalesce(change_history, '[]'::jsonb) || jsonb_build_array(
           jsonb_build_object('at', now(), 'actor', p_actor, 'change', 'Kept after a retirement proposal'))
   WHERE id = req.target_value_set_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.keep_value_set(uuid, text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
