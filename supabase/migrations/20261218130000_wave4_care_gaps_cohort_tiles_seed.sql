-- Wave 4, step 1 (docs/use-catalogue/wave4.md): seed the uses whose sets exist already, so no catalogue order can
-- carry them. Existing use kinds only; nothing here touches invoices, charge lines, billing codes or totals.
--
--   Type 2 diabetes mellitus            Care Gaps            care_gap "statin-diabetes": diabetes without a statin
--                                                            (expected set SPEHR Statins, the wave 2 order; the
--                                                            published diabetes set carries no care_gap row yet)
--   COPD                                Cohort Counts Strip  cohort_tile "copd-registry"
--   Type 2 diabetes mellitus            Cohort Counts Strip  cohort_tile "diabetes-registry"
--   SPEHR Ischemic Stroke               Cohort Counts Strip  cohort_tile "stroke-cohort"
--   SPEHR Atrial Fibrillation           Cohort Counts Strip  cohort_tile "af-registry"
--   SPEHR Heart Failure                 Cohort Counts Strip  cohort_tile "hf-registry"      (wave 1 order)
--   SPEHR Malignant Neoplastic Disease  Cohort Counts Strip  cohort_tile "cancer-registry"  (wave 1 order)
--
-- The other wave 4 gaps (suspected sepsis or community-acquired pneumonia without an antibiotic; suspected sepsis
-- without blood cultures) are carried by the catalogue orders SPEHR Systemic Antibiotics and SPEHR Blood Culture
-- Procedures (use-catalogue.ts, ranks 41-42) and wired when each is imported.
--
-- Readers: src/lib/care-gaps.ts (sets by name, bound to "Care Gaps", else the published library; a gap is silent until
-- both of its sets are published) and src/hooks/useCohortCounts.ts (admitted patients with an active condition or an
-- admission code on patients.snomed_codes in the set; a tile is hidden until its set is published). No dependency row
-- is needed. The rows are the TypeScript WAVE4_SEEDED_USES (supabase/functions/_shared/use-catalogue.ts; a test
-- compares them). Idempotent: a uses row that exists (possibly tuned, or switched off) is never overwritten. Nothing
-- else is written.

INSERT INTO public.value_set_uses (consumer, value_set_name, use_type, config, enabled, notes)
SELECT r->>'consumer', r->>'value_set_name', r->>'use_type', r->'config', true,
       'Wave 4 use catalogue, step 1: care gaps and registry tiles on sets that already exist'
  FROM jsonb_array_elements($uses$
[
  {"consumer":"Care Gaps","value_set_name":"Type 2 diabetes mellitus","use_type":"care_gap","config":{"gap_key":"statin-diabetes","message":"Diabetes without a statin — start a moderate-intensity statin for age 40-75 unless contraindicated (HEDIS statin therapy for diabetes)","severity":"INFO","condition_set":"Type 2 diabetes mellitus","expected_set":"SPEHR Statins","lookback_days":365,"rule_order":21}},
  {"consumer":"Cohort Counts Strip","value_set_name":"COPD","use_type":"cohort_tile","config":{"tile_key":"copd-registry","label":"COPD","subtitle":"COPD value set","description":"COPD and acute exacerbations","order":30}},
  {"consumer":"Cohort Counts Strip","value_set_name":"Type 2 diabetes mellitus","use_type":"cohort_tile","config":{"tile_key":"diabetes-registry","label":"Diabetes","subtitle":"Type 2 diabetes mellitus value set","description":"type 2 diabetes with or without complications","order":40}},
  {"consumer":"Cohort Counts Strip","value_set_name":"SPEHR Ischemic Stroke","use_type":"cohort_tile","config":{"tile_key":"stroke-cohort","label":"Stroke","subtitle":"SPEHR Ischemic Stroke value set","description":"acute ischaemic stroke (stroke core measures)","order":50}},
  {"consumer":"Cohort Counts Strip","value_set_name":"SPEHR Atrial Fibrillation","use_type":"cohort_tile","config":{"tile_key":"af-registry","label":"AF","subtitle":"SPEHR Atrial Fibrillation value set","description":"atrial fibrillation, paroxysmal or persistent","order":60}},
  {"consumer":"Cohort Counts Strip","value_set_name":"SPEHR Heart Failure","use_type":"cohort_tile","config":{"tile_key":"hf-registry","label":"Heart Failure","subtitle":"SPEHR Heart Failure value set","description":"heart failure of any type","order":70}},
  {"consumer":"Cohort Counts Strip","value_set_name":"SPEHR Malignant Neoplastic Disease","use_type":"cohort_tile","config":{"tile_key":"cancer-registry","label":"Oncology","subtitle":"SPEHR Malignant Neoplastic Disease value set","description":"breast, colon, lung, prostate and other active cancers","order":80}}
]
$uses$::jsonb) AS r
ON CONFLICT (consumer, value_set_name, use_type) DO NOTHING;
