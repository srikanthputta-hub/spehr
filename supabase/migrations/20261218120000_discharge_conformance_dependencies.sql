-- Discharge Conformance: register the six value sets it reads (docs/use-catalogue/wave3.md, structural gap 10).
--
-- src/lib/discharge-conformance.ts validates the discharge FHIR bundle against six sets it loads through
-- loadPublishedValueSetsForConsumer({ consumer: "Discharge Conformance" }), i.e. through value_set_dependencies rows
-- joined to their published set. There were no such rows, so the check found no set and was skipped (fail-open) on every
-- discharge. This adds one row per set:
--
--   ED Chief Complaints        Condition (encounter-diagnosis)     SNOMED CT
--   Chronic Conditions         Condition (problem-list-item)       SNOMED CT
--   Medicinal Products         MedicationRequest / Administration  RxNorm, SNOMED CT
--   Allergy Substances         AllergyIntolerance                  SNOMED CT
--   Vital Signs Observations   Observation (vital-signs)           LOINC
--   ED Lab Panels              Observation (laboratory)            LOINC
--
-- Each row is bound to the published library set of exactly that name when one exists. On 2026-12-18 none of the six
-- names is published, so all six rows are inserted UNBOUND (value_set_id NULL); the check keeps failing open until a
-- set of that name is published and bound. Note: an unbound row is a waiting dependency, which the Auto Terminologist's
-- requirement pass turns into a brief (required = false: normal priority).
--
-- Idempotent: a waiting row of the same consumer and name is bound in place (once its set is published), and a row is
-- inserted only when the consumer has none of that name. Nothing else is written.

-- 1. Bind a waiting row of the same consumer and name, if one exists and its set is published.
UPDATE public.value_set_dependencies d
   SET value_set_id = v.id, updated_at = now()
  FROM (VALUES ('ED Chief Complaints'), ('Chronic Conditions'), ('Medicinal Products'), ('Allergy Substances'),
               ('Vital Signs Observations'), ('ED Lab Panels')) AS x(set_name)
  JOIN public.custom_value_sets v ON v.name = x.set_name AND v.status = 'published'
 WHERE d.consumer = 'Discharge Conformance' AND d.value_set_name = x.set_name AND d.value_set_id IS NULL;

-- 2. Insert one where the consumer has none of that name: bound when the set is published, else waiting.
INSERT INTO public.value_set_dependencies
  (consumer, consumer_file, value_set_id, value_set_name, lookup_mode, required, purpose, notes, created_by_type)
SELECT 'Discharge Conformance', 'src/lib/discharge-conformance.ts',
       (SELECT v.id FROM public.custom_value_sets v
         WHERE v.name = x.set_name AND v.status = 'published'
         ORDER BY v.updated_at DESC NULLS LAST LIMIT 1),
       x.set_name, 'by_name', false, x.purpose,
       'Wave 3 use catalogue (structural gap 10): the conformance check reads this set by name', 'system'
  FROM (VALUES
    ('ED Chief Complaints', 'Discharge FHIR conformance: encounter-diagnosis Conditions are checked against this set (SNOMED CT)'),
    ('Chronic Conditions', 'Discharge FHIR conformance: problem-list Conditions are checked against this set (SNOMED CT)'),
    ('Medicinal Products', 'Discharge FHIR conformance: MedicationRequest / MedicationAdministration codes are checked against this set (RxNorm, SNOMED CT)'),
    ('Allergy Substances', 'Discharge FHIR conformance: AllergyIntolerance substances are checked against this set (SNOMED CT)'),
    ('Vital Signs Observations', 'Discharge FHIR conformance: vital-sign Observations are checked against this set (LOINC)'),
    ('ED Lab Panels', 'Discharge FHIR conformance: laboratory Observations are checked against this set (LOINC)')
  ) AS x(set_name, purpose)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.value_set_dependencies d
    WHERE d.consumer = 'Discharge Conformance' AND d.value_set_name = x.set_name);
