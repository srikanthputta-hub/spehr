-- Stay inside the Supabase free transfer allowance: the outbound FHIR poll
-- remembers what it delivered per patient and sends only what changed.
CREATE TABLE IF NOT EXISTS public.fhir_push_hashes (
  mrn text PRIMARY KEY REFERENCES public.patients(mrn) ON UPDATE CASCADE ON DELETE CASCADE,
  hashes jsonb NOT NULL DEFAULT '{}'::jsonb,
  pushed_at timestamptz NOT NULL DEFAULT now()
);
-- Only the poll (service role) uses it: no policies, so no browser can read it.
ALTER TABLE public.fhir_push_hashes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fhir_push_hashes FROM anon, authenticated;

-- Changes made within five minutes travel together instead of one by one.
SELECT cron.alter_job(jobid, schedule => '*/5 * * * *')
FROM cron.job
WHERE jobname IN ('fhir-outbound-poll-2min', 'fhir-inbound-poll-3min');
