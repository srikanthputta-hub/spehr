-- Auto Terminologist Phase 0: unstick the queue, quiet the log, count real demand.
--
-- NOT APPLIED. Written for review. Apply to `qxyvmvtecnnwqeqaouzh` BEFORE
-- deploying the updated `auto-terminologist-cycle` edge function (the new
-- function reads/writes the columns and tables created here; the old function
-- keeps working against the new schema, with two caveats noted under
-- "Interaction with the OLD function" below).
--
-- What it does, in order (all additive; every statement is idempotent):
--   1. New columns: terminology_requests.umls_candidates / last_logged_at /
--      last_logged_state_hash, custom_value_sets.review_due_at.
--   2. New table terminology_request_evidence (UNIQUE (request_id, mrn)) and a
--      trigger that makes terminology_requests.occurrence_count = the number of
--      DISTINCT patients (never below 1).
--   3. New table auto_terminologist_log_archive (RLS on, no policies:
--      service-role/owner only).
--   4. New partial unique index terminology_requests_active_dedup_idx, so a
--      request that the demand pass moves out of `pending` still dedupes.
--      (`terminology_requests.status` is plain text with no CHECK constraint or
--      enum — verified — so the new statuses `awaiting_steward`,
--      `clarification_needed` and `superseded` need no DDL.)
--   5. Data moves, inside one transaction, with a snapshot of every row they
--      change in terminology_requests_phase0_backup so the rollback is exact:
--        a. supersede the old proactive sweep's mis-keyed requests ("bad" is
--           defined precisely at step 5a),
--        b. reconstruct evidence + recompute occurrence_count,
--        c. backfill the `pending` queue: empty seeds -> clarification_needed,
--           coded seeds -> awaiting_steward,
--        d. archive historical duplicate `requested` log rows (MOVED to
--           auto_terminologist_log_archive; nothing is destroyed).
--
-- NEVER touched: seed_codes (no statement below writes it), custom_value_sets
-- content/status, deprecate requests, resolved/rejected/sent_to_vsac rows.
--
-- Interaction with the OLD function (if it runs between this migration and the
-- new deploy): it will keep logging one `requested` row per gated request per
-- cycle (re-run step 5d afterwards; it is idempotent), and its pending-only
-- selects will simply not see rows already parked as awaiting_steward /
-- clarification_needed. Deploy the new function promptly after applying.
--
-- ROLLBACK (run in this order):
--   -- 1. restore archived log rows
--   INSERT INTO public.auto_terminologist_log (id, run_at, message, value_set_id, confidence, action, theme, codes_count, created_at)
--     SELECT id, run_at, message, value_set_id, confidence, action, theme, codes_count, created_at
--     FROM public.auto_terminologist_log_archive ON CONFLICT (id) DO NOTHING;
--   -- 2. restore every request this migration changed (status, notes, count, resolved_at)
--   UPDATE public.terminology_requests r
--      SET status = b.status, quality_gate_notes = b.quality_gate_notes,
--          occurrence_count = b.occurrence_count, resolved_at = b.resolved_at
--     FROM public.terminology_requests_phase0_backup b WHERE b.request_id = r.id;
--   -- 3. remove the objects (the trigger first)
--   DROP TRIGGER  IF EXISTS trg_terminology_request_evidence_count ON public.terminology_request_evidence;
--   DROP FUNCTION IF EXISTS public.recount_terminology_request_occurrences();
--   DROP INDEX    IF EXISTS public.terminology_requests_active_dedup_idx;
--   DROP TABLE    IF EXISTS public.terminology_request_evidence;
--   DROP TABLE    IF EXISTS public.auto_terminologist_log_archive;
--   DROP TABLE    IF EXISTS public.terminology_requests_phase0_backup;
--   ALTER TABLE public.terminology_requests
--     DROP COLUMN IF EXISTS umls_candidates, DROP COLUMN IF EXISTS last_logged_at,
--     DROP COLUMN IF EXISTS last_logged_state_hash;
--   ALTER TABLE public.custom_value_sets DROP COLUMN IF EXISTS review_due_at;
--   -- (step 2 must precede step 3's DROP of the backup; superseded/awaiting rows
--   --  return to their original `pending` status.)

BEGIN;

-- 1. Columns ----------------------------------------------------------------

ALTER TABLE public.terminology_requests
  ADD COLUMN IF NOT EXISTS umls_candidates jsonb,
  ADD COLUMN IF NOT EXISTS last_logged_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_logged_state_hash text;

COMMENT ON COLUMN public.terminology_requests.umls_candidates IS
  'UMLS concepts the Auto Terminologist found for the request''s clinical keyword: {keyword, search_type, sab, searched_at, hits:[{code,display,vocabulary}]}. SUGGESTIONS for a steward only — never merged into seed_codes. NULL = no search has run yet; hits = [] means UMLS answered with nothing.';
COMMENT ON COLUMN public.terminology_requests.last_logged_at IS
  'When the Auto Terminologist last wrote an activity-log row about this request. Part of state-change logging (survives cold edge-function isolates).';
COMMENT ON COLUMN public.terminology_requests.last_logged_state_hash IS
  'Fingerprint of the state last logged for this request (status + gate note). The engine logs again only when this changes.';

ALTER TABLE public.custom_value_sets
  ADD COLUMN IF NOT EXISTS review_due_at timestamptz;

COMMENT ON COLUMN public.custom_value_sets.review_due_at IS
  'When this value set''s next review falls due: last published or re-synced from VSAC + 365 days (VSAC''s one-year review cycle). Maintained by the Auto Terminologist staleness pass; informational — nothing is auto-re-synced.';

-- 2. Evidence of real demand (distinct patients) -----------------------------

CREATE TABLE IF NOT EXISTS public.terminology_request_evidence (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    uuid        NOT NULL REFERENCES public.terminology_requests(id) ON DELETE CASCADE,
  mrn           text        NOT NULL,
  source        text        NOT NULL DEFAULT 'unknown',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT terminology_request_evidence_request_mrn_key UNIQUE (request_id, mrn)
);

COMMENT ON TABLE public.terminology_request_evidence IS
  'One row per distinct patient (mrn) behind a terminology_requests row. occurrence_count on the request is recomputed from this table, so a patient re-visited by the proactive sweep counts once.';

ALTER TABLE public.terminology_request_evidence ENABLE ROW LEVEL SECURITY;

-- The browser copy of the cycle runs as anon and files requests, so it must
-- be able to record evidence; no update/delete path exists or is granted.
DROP POLICY IF EXISTS term_request_evidence_select ON public.terminology_request_evidence;
CREATE POLICY term_request_evidence_select ON public.terminology_request_evidence
  FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS term_request_evidence_insert ON public.terminology_request_evidence;
CREATE POLICY term_request_evidence_insert ON public.terminology_request_evidence
  FOR INSERT TO anon, authenticated WITH CHECK (true);

GRANT SELECT, INSERT ON public.terminology_request_evidence TO anon, authenticated;
GRANT ALL ON public.terminology_request_evidence TO service_role;

CREATE OR REPLACE FUNCTION public.recount_terminology_request_occurrences()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  rid uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.request_id ELSE NEW.request_id END;
BEGIN
  UPDATE public.terminology_requests r
     SET occurrence_count = GREATEST(1, (SELECT count(*) FROM public.terminology_request_evidence e WHERE e.request_id = rid))
   WHERE r.id = rid;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_terminology_request_evidence_count ON public.terminology_request_evidence;
CREATE TRIGGER trg_terminology_request_evidence_count
  AFTER INSERT OR DELETE ON public.terminology_request_evidence
  FOR EACH ROW EXECUTE FUNCTION public.recount_terminology_request_occurrences();

-- 3. Log archive + rollback snapshot -----------------------------------------

CREATE TABLE IF NOT EXISTS public.auto_terminologist_log_archive (
  LIKE public.auto_terminologist_log INCLUDING DEFAULTS
);
ALTER TABLE public.auto_terminologist_log_archive
  ADD COLUMN IF NOT EXISTS archived_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS archive_reason text;
CREATE UNIQUE INDEX IF NOT EXISTS auto_terminologist_log_archive_id_idx
  ON public.auto_terminologist_log_archive (id);
ALTER TABLE public.auto_terminologist_log_archive ENABLE ROW LEVEL SECURITY; -- no policies: service-role/owner only

-- Pre-migration values of every terminology_requests row steps 5a-5c change,
-- so the rollback above is exact. First write wins (ON CONFLICT DO NOTHING), so
-- re-running the migration never overwrites the true originals.
CREATE TABLE IF NOT EXISTS public.terminology_requests_phase0_backup (
  request_id         uuid PRIMARY KEY,
  status             text,
  quality_gate_notes text,
  occurrence_count   integer,
  resolved_at        timestamptz,
  backed_up_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.terminology_requests_phase0_backup ENABLE ROW LEVEL SECURITY; -- no policies

-- 4. Dedup that survives leaving `pending` ----------------------------------
-- Same key as terminology_requests_pending_dedup_idx, but covering every state
-- in which a create request is still "the" live request for its gap. Must stay
-- in sync with ACTIVE_REQUEST_STATUSES in supabase/functions/_shared/value-set-registry.ts.
-- (The old pending-only index is left in place; it is implied by this one.)
CREATE UNIQUE INDEX IF NOT EXISTS terminology_requests_active_dedup_idx
  ON public.terminology_requests (requesting_consumer, requested_name)
  WHERE request_type = 'create'
    AND status IN ('pending', 'awaiting_steward', 'clarification_needed');

-- 5. Data moves ---------------------------------------------------------------

-- 5a. Supersede the old proactive sweep's mis-keyed requests -----------------
-- "Bad" is defined precisely, for consumer 'Auto Terminologist · Proactive Sweep',
-- create requests that are still live (pending / awaiting_steward / clarification_needed):
--   (i)   named `Drug-Allergy coverage for "<first allergy>"`: seeded with every
--         drug on a chart that no value set contains (lisinopril, apixaban, ...),
--         whatever its relation to the allergy;
--   (ii)  named `Allergy-class coverage for "<substance>"`: always empty seeds;
--   (iii) named `Condition coverage for "<free text>"` where the quoted text is
--         NOT a coded display (conditions.snomed_display / icd10_display) for
--         that row's own seed code — i.e. named from the free-text chief
--         complaint — OR it is a later duplicate for a code that already has a
--         correctly-named row (the earliest correctly-named row per code is the
--         one kept).
-- Kept as-is: correctly-named, earliest-per-code condition requests.
-- The replacement requests are filed by the new sweep under new names
-- (`Allergen-class coverage for ...`) and per-code condition names.
WITH live_sweep AS (
  SELECT id, requested_name, requested_at,
         seed_codes -> 0 ->> 'code' AS code,
         lower((regexp_match(requested_name, '^Condition coverage for "(.*)"$'))[1]) AS quoted
    FROM public.terminology_requests
   WHERE requesting_consumer = 'Auto Terminologist · Proactive Sweep'
     AND request_type = 'create'
     AND status IN ('pending', 'awaiting_steward', 'clarification_needed')
),
named_from_code AS (
  SELECT s.* FROM live_sweep s
   WHERE s.requested_name LIKE 'Condition coverage for %'
     AND EXISTS (
       SELECT 1 FROM public.conditions c
        WHERE (c.snomed_code = s.code AND lower(c.snomed_display) = s.quoted)
           OR (c.icd10_code  = s.code AND lower(c.icd10_display)  = s.quoted))
),
keep AS (
  SELECT DISTINCT ON (code) id FROM named_from_code ORDER BY code, requested_at, id
),
bad AS (
  SELECT id,
         CASE
           WHEN requested_name LIKE 'Drug-Allergy coverage for %' THEN 'seeded with unrelated drugs, named after the first allergy only'
           WHEN requested_name LIKE 'Allergy-class coverage for %' THEN 'allergy-class request with empty seed codes'
           WHEN requested_name LIKE 'Condition coverage for %' AND id IN (SELECT id FROM named_from_code) THEN 'duplicate of an earlier request for the same condition code'
           WHEN requested_name LIKE 'Condition coverage for %' THEN 'named from free-text chief complaint, not the coded display'
         END AS reason
    FROM live_sweep
   WHERE id NOT IN (SELECT id FROM keep)
     AND (requested_name LIKE 'Drug-Allergy coverage for %'
       OR requested_name LIKE 'Allergy-class coverage for %'
       OR requested_name LIKE 'Condition coverage for %')
),
snap AS (
  INSERT INTO public.terminology_requests_phase0_backup (request_id, status, quality_gate_notes, occurrence_count, resolved_at)
  SELECT r.id, r.status, r.quality_gate_notes, r.occurrence_count, r.resolved_at
    FROM public.terminology_requests r JOIN bad USING (id)
  ON CONFLICT (request_id) DO NOTHING
  RETURNING request_id
)
UPDATE public.terminology_requests r
   SET status = 'superseded',
       resolved_at = COALESCE(r.resolved_at, now()),
       quality_gate_notes = 'Superseded by Auto Terminologist Phase 0: ' || bad.reason ||
                            '. The sweep now files one request per allergen class and per condition code.'
  FROM bad
 WHERE r.id = bad.id;

-- 5b. Evidence: reconstruct what can be reconstructed -------------------------
-- History CANNOT be fully reconstructed: the old engine only stored the LAST
-- patient on a request (related_mrn) and counted visits, not patients. So:
--   * every create request with a related_mrn gets that patient as evidence
--     (source 'related_mrn_backfill', first_seen_at = the request's own time);
--   * every surviving sweep condition request additionally gets the admitted
--     patients who CURRENTLY have that code as an active condition
--     (source 'sweep_backfill'): "distinct patients currently matching".
-- Everything else resets to a count of 1 (step below).
INSERT INTO public.terminology_requests_phase0_backup (request_id, status, quality_gate_notes, occurrence_count, resolved_at)
SELECT r.id, r.status, r.quality_gate_notes, r.occurrence_count, r.resolved_at
  FROM public.terminology_requests r
 WHERE r.request_type = 'create'
ON CONFLICT (request_id) DO NOTHING;

INSERT INTO public.terminology_request_evidence (request_id, mrn, source, first_seen_at)
SELECT r.id, btrim(r.related_mrn), 'related_mrn_backfill', r.requested_at
  FROM public.terminology_requests r
 WHERE r.request_type = 'create' AND btrim(coalesce(r.related_mrn, '')) <> ''
ON CONFLICT (request_id, mrn) DO NOTHING;

INSERT INTO public.terminology_request_evidence (request_id, mrn, source, first_seen_at)
SELECT DISTINCT r.id, c.mrn, 'sweep_backfill', now()
  FROM public.terminology_requests r
  JOIN public.conditions c
    ON c.clinical_status = 'active'
   AND ((r.vocabulary = 'SNOMED CT' AND c.snomed_code = r.seed_codes -> 0 ->> 'code')
     OR (r.vocabulary = 'ICD-10'    AND c.icd10_code  = r.seed_codes -> 0 ->> 'code'))
  JOIN public.patients p ON p.mrn = c.mrn AND p.status = 'Admitted'
 WHERE r.requesting_consumer = 'Auto Terminologist · Proactive Sweep'
   AND r.request_type = 'create'
   AND r.requested_name LIKE 'Condition coverage for %'
   AND r.status IN ('pending', 'awaiting_steward', 'clarification_needed')
ON CONFLICT (request_id, mrn) DO NOTHING;

-- The trigger has already recomputed rows that gained evidence. Rows with NO
-- evidence at all (no related_mrn) cannot show a patient, so reset them to 1
-- rather than keep a visit counter (e.g. 620 on a Safety Alerts Engine row).
UPDATE public.terminology_requests r
   SET occurrence_count = 1
 WHERE r.request_type = 'create'
   AND r.occurrence_count IS DISTINCT FROM 1
   AND NOT EXISTS (SELECT 1 FROM public.terminology_request_evidence e WHERE e.request_id = r.id);

-- 5c. Backfill the stuck `pending` queue ---------------------------------------
-- The demand pass skipped any pending row that already had recommended_type, so
-- these have sat in `pending` forever. Coded seeds -> awaiting_steward (a
-- steward's decision); empty seeds -> clarification_needed. (The function
-- re-gates both kinds every cycle, so a mis-sorted row corrects itself.)
UPDATE public.terminology_requests r
   SET status = CASE WHEN jsonb_array_length(coalesce(r.seed_codes, '[]'::jsonb)) = 0
                     THEN 'clarification_needed' ELSE 'awaiting_steward' END,
       -- keep other notes (e.g. VSAC discovery's "already in the library" pointer);
       -- only the quality-gate's own stale wording is cleared once the gate passes
       quality_gate_notes = CASE
         WHEN jsonb_array_length(coalesce(r.seed_codes, '[]'::jsonb)) = 0
           THEN coalesce(r.quality_gate_notes, 'No seed codes supplied — no scan match available yet')
         WHEN r.quality_gate_notes LIKE 'Rejected by quality gate%'
           OR r.quality_gate_notes LIKE 'No seed codes supplied%' THEN NULL
         ELSE r.quality_gate_notes END
 WHERE r.request_type = 'create' AND r.status = 'pending';

-- 5d. Archive historical duplicate `requested` log rows ------------------------
-- The same gated request was logged once per 10-minute cycle (27,8xx rows that
-- collapse to ~21 distinct messages once the leading clock label is stripped).
-- Keep the FIRST row of each distinct (theme, message-without-clock, codes_count);
-- MOVE the rest to auto_terminologist_log_archive.
CREATE TEMP TABLE _phase0_log_dupes ON COMMIT DROP AS
SELECT id FROM (
  SELECT id,
         row_number() OVER (
           PARTITION BY theme, regexp_replace(message, '^[^—]*— ', ''), codes_count
           ORDER BY run_at, id) AS rn
    FROM public.auto_terminologist_log
   WHERE action = 'requested'
) d WHERE rn > 1;

INSERT INTO public.auto_terminologist_log_archive (id, run_at, message, value_set_id, confidence, action, theme, codes_count, created_at, archive_reason)
SELECT l.id, l.run_at, l.message, l.value_set_id, l.confidence, l.action, l.theme, l.codes_count, l.created_at,
       'Phase 0: duplicate `requested` row (same request, same state, re-logged every cycle)'
  FROM public.auto_terminologist_log l
 WHERE l.id IN (SELECT id FROM _phase0_log_dupes)
ON CONFLICT (id) DO NOTHING;

DELETE FROM public.auto_terminologist_log l
 WHERE l.id IN (SELECT id FROM _phase0_log_dupes)
   AND EXISTS (SELECT 1 FROM public.auto_terminologist_log_archive a WHERE a.id = l.id);

COMMIT;
