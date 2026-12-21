-- Tag "SPEHR Chronic Condition Risk Adjustment Diagnoses" as a Billing value
-- set, so invoice generation (generateInvoiceForPatient in
-- src/lib/auto-doc.server.ts, which loads published value sets with
-- clinical_application = 'Billing') picks it up for risk-adjustment (HCC)
-- diagnosis lines.
--
-- ALREADY APPLIED LIVE (owner approved). This file records that change in the
-- repo; it is idempotent (only touches the row when it is not tagged yet), so
-- running it again is a no-op.

UPDATE public.custom_value_sets
   SET clinical_application = 'Billing',
       updated_at = now(),
       change_history = coalesce(change_history, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
         'at', now(),
         'actor', 'Claude (owner approved)',
         'change', 'Tagged clinical_application = Billing so invoice generation loads it for risk-adjustment (HCC) diagnosis lines'
       ))
 WHERE name = 'SPEHR Chronic Condition Risk Adjustment Diagnoses'
   AND status = 'published'
   AND clinical_application IS DISTINCT FROM 'Billing';
