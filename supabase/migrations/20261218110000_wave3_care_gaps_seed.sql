-- Wave 3, step 1 (docs/use-catalogue/wave3.md): seed the two care gaps whose sets both exist already, so no catalogue
-- order can carry them. Needs 20261218100000_value_set_uses_care_gap_gaps.sql first only for the multi-gap rows the
-- catalogue orders carry; the two rows below are single gaps and are valid under either validator.
--
--   SPEHR Heart Failure   Care Gaps   care_gap "acei-arb-hf": heart failure without an ACE inhibitor / ARB
--                                     (expected set SPEHR ACE Inhibitors and ARBs, a wave 1 order whose own use is drug
--                                     pair rule 9; SPEHR Heart Failure is a wave 1 order whose use is the "HF" chip)
--   COPD                  Care Gaps   care_gap "maintenance-inhaler-copd": COPD without a long-acting maintenance
--                                     bronchodilator (expected set SPEHR Inhaled Anticholinergic Bronchodilators, the
--                                     wave 2 order; COPD is published and its use is a chart chip)
--
-- The other wave 3 gaps (VTE prophylaxis; heart failure without a beta blocker or an MRA; ACS without an antiplatelet,
-- a P2Y12 inhibitor or a beta blocker; ischaemic stroke without an antithrombotic) are carried by the catalogue orders
-- for SPEHR VTE Risk Conditions, SPEHR Beta Blockers, SPEHR Antiplatelet Agents, SPEHR P2Y12 Inhibitors and SPEHR
-- Mineralocorticoid Receptor Antagonists (use-catalogue.ts, ranks 36-40) and wired when each is imported.
--
-- Reader: src/lib/care-gaps.ts. It looks each set up by name (bound to "Care Gaps", else the published library), so no
-- dependency row is needed, and a row whose sets are not all published yet is silent until they are (today SPEHR Heart
-- Failure, SPEHR ACE Inhibitors and ARBs and SPEHR Inhaled Anticholinergic Bronchodilators are not). The rows are the
-- TypeScript WAVE3_SEEDED_USES (supabase/functions/_shared/use-catalogue.ts; a test compares them). Idempotent: a uses
-- row that exists (possibly tuned, or switched off) is never overwritten. Nothing else is written.

INSERT INTO public.value_set_uses (consumer, value_set_name, use_type, config, enabled, notes)
SELECT r->>'consumer', r->>'value_set_name', r->>'use_type', r->'config', true,
       'Wave 3 use catalogue, step 1: care gaps on sets that already exist'
  FROM jsonb_array_elements($uses$
[
  {"consumer":"Care Gaps","value_set_name":"SPEHR Heart Failure","use_type":"care_gap","config":{"gap_key":"acei-arb-hf","message":"Heart failure without an ACE inhibitor, ARB or ARNI — start one unless contraindicated (heart failure core measure: ACEI/ARB for LV systolic dysfunction)","severity":"MODERATE","condition_set":"SPEHR Heart Failure","expected_set":"SPEHR ACE Inhibitors and ARBs","lookback_days":365,"rule_order":70}},
  {"consumer":"Care Gaps","value_set_name":"COPD","use_type":"care_gap","config":{"gap_key":"maintenance-inhaler-copd","message":"COPD without a long-acting maintenance bronchodilator — start a long-acting antimuscarinic (tiotropium) before discharge and check inhaler technique","severity":"MODERATE","condition_set":"COPD","expected_set":"SPEHR Inhaled Anticholinergic Bronchodilators","lookback_days":365,"rule_order":80}}
]
$uses$::jsonb) AS r
ON CONFLICT (consumer, value_set_name, use_type) DO NOTHING;
