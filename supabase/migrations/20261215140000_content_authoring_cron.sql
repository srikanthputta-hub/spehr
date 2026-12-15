-- Content authoring gets its own scheduled run. The platform stops an edge function after 150 seconds; the main
-- cycle (05/06/17/18 UTC) already spends 30 to 100 of them, so authoring inside it was cut off (HTTP 546) and lost.
-- This job calls the same function with {"authorContent": true}: no other pass, no lease, its own time budget.
-- It runs three times in each of the hours after a cycle, and costs almost nothing when no brief needs content.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'auto-terminologist-author-content') THEN
    PERFORM cron.schedule(
      'auto-terminologist-author-content',
      '15,35,55 5,6,17,18 * * *',
      $job$
      SELECT net.http_post(
        url := 'https://qxyvmvtecnnwqeqaouzh.supabase.co/functions/v1/auto-terminologist-cycle',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InF4eXZtdnRlY25ud3FlcWFvdXpoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODgyNzAwNzgsImV4cCI6MjEwMzg0NjA3OH0.txuCCFhxmQYa_qdd7rj0NrOAIEy-LbtpWyXUCdPPf04'
        ),
        body := '{"authorContent": true}'::jsonb,
        timeout_milliseconds := 150000
      );
      $job$
    );
  END IF;
END $$;
