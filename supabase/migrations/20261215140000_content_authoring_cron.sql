-- Content authoring gets its own scheduled run. The platform stops an edge function after 150 seconds; the main
-- cycle (05/06/17/18 UTC) already spends 30 to 100 of them, so authoring inside it was cut off (HTTP 546) and lost.
-- This job calls the same function with {"authorContent": true}: no other pass, no lease, its own time budget.
-- It runs three times in each of the hours after a cycle, and costs almost nothing when no brief needs content.
-- The command is copied from the working cycle job (its URL and key), with only the body changed.
DO $$
DECLARE
  cycle_cmd text;
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'auto-terminologist-author-content') THEN
    RETURN;
  END IF;
  SELECT command INTO cycle_cmd FROM cron.job
   WHERE command LIKE '%functions/v1/auto-terminologist-cycle%' AND command LIKE '%"scheduled": true%'
   ORDER BY jobid LIMIT 1;
  IF cycle_cmd IS NULL THEN
    RAISE NOTICE 'cycle cron job not found; content authoring job not created';
    RETURN;
  END IF;
  PERFORM cron.schedule(
    'auto-terminologist-author-content',
    '15,35,55 5,6,17,18 * * *',
    replace(cycle_cmd, '{"scheduled": true}', '{"authorContent": true}')
  );
END $$;
