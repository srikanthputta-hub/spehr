-- Phase 1b: verified-only authoring board (background verification + mark-as-authored).
--
-- NOT APPLIED. Written for review. Apply to `qxyvmvtecnnwqeqaouzh` BEFORE
-- merging/deploying the updated `auto-terminologist-cycle` edge function (the
-- new verification pass reads and writes the columns added here). Until then
-- the old function and the dashboard are unaffected.
--
-- Why: the owner's browser agent (Claude in Chrome) READS the dashboard and
-- authors value sets in the VSAC Authoring Tool, and it does not cross-verify.
-- So every secondary check happens in the background (the engine's
-- verification pass, deterministic, authoritative sources only, no LLM) and
-- only a value set that PASSED all checks is ever offered as work to do. This
-- migration adds the storage and the database-side guarantees:
--   * a packet can only be authored if its verification_status is 'passed';
--   * any edit to its content silently invalidates a past pass;
--   * "Mark as authored" is one audited RPC, not a client-side status write.
--
-- What it does, in order (additive; every statement is idempotent; one transaction):
--   1. Adds four columns to public.vsac_authoring_packets:
--        verification_status text NOT NULL DEFAULT 'pending'   ('pending'|'passed'|'failed')
--        verification        jsonb NOT NULL DEFAULT '{}'        (checks, failures, warnings, versions, last_error)
--        verified_at         timestamptz                        (set when status becomes 'passed')
--        authored_at         timestamptz                        (set by packet_mark_authored)
--      plus CHECK constraints (status values, verification is an object,
--      'passed' requires verified_at) and an index on (verification_status, status).
--      Every existing row (the five seeds) gets verification_status 'pending'; their
--      `status` is untouched.
--   2. A BEFORE UPDATE trigger (trg_vsac_packets_invalidate_verification): if any
--      CONTENT column changes (title, consumer_ref, purpose, code_system,
--      code_system_version, definition_type, grouping_oids, codes, excluded_codes,
--      and clinical_questions: see below) and the same UPDATE does not itself change
--      verification_status, the row goes back to verification_status 'pending'
--      with verified_at NULL. So a pass can never outlive an edit.
--   3. packet_transition (CREATE OR REPLACE, otherwise byte-identical to Phase 1):
--      moving INTO 'authoring_in_vsac' now also requires verification_status =
--      'passed' (and verified_at set).
--   4. New RPC packet_mark_authored(p_packet_id, p_author, p_actor, p_note):
--      SECURITY DEFINER, search_path = public, EXECUTE to anon/authenticated/
--      service_role (like the other RPCs). Requires status = 'ready_to_author',
--      verification_status = 'passed', every clinical question decided, and a
--      non-empty author (<= 200 chars). Sets authored_by, authored_at = now(),
--      moves the packet to 'authoring_in_vsac' (through the existing guard flag),
--      appends the optional note to notes, and writes one audit_events row
--      (operation 'status_changed', detail {from, to, authored_by, via:'mark_authored'}).
--
-- Unchanged on purpose: RLS and grants on all tables (anon/authenticated SELECT
-- only), no direct status writes, the append-only log tables, the audit_events
-- CHECK constraint, the author <> steward rule at 'published', and every other
-- RPC. The engine (service_role) writes verification_* directly; that is the
-- only writer besides the RPCs. Verification outcomes live in the
-- `verification` jsonb only, never in audit_events.
--
-- Deviation from the Phase 1b contract: `clinical_questions` is also a trigger
-- "content" column. Without it a packet that FAILED because a question was
-- undecided would stay failed after the decision is recorded (decisions do not
-- touch the other content columns), and nothing would re-verify it.
--
-- ROLLBACK (nothing else depends on these objects):
--   DROP FUNCTION IF EXISTS public.packet_mark_authored(uuid, text, text, text);
--   DROP TRIGGER  IF EXISTS trg_vsac_packets_invalidate_verification ON public.vsac_authoring_packets;
--   DROP FUNCTION IF EXISTS public.vsac_packets_invalidate_verification();
--   -- Restore the Phase 1 packet_transition: re-run section "6a" (CREATE OR REPLACE
--   -- FUNCTION public.packet_transition ...) of 20261203150000_phase1_vsac_authoring_packets.sql.
--   DROP INDEX IF EXISTS public.vsac_authoring_packets_verification_idx;
--   ALTER TABLE public.vsac_authoring_packets
--     DROP CONSTRAINT IF EXISTS vsac_authoring_packets_verification_status_chk,
--     DROP CONSTRAINT IF EXISTS vsac_authoring_packets_verification_shape_chk,
--     DROP CONSTRAINT IF EXISTS vsac_authoring_packets_verified_at_chk,
--     DROP COLUMN IF EXISTS verification_status, DROP COLUMN IF EXISTS verification,
--     DROP COLUMN IF EXISTS verified_at,         DROP COLUMN IF EXISTS authored_at;
--   -- (Dropping the columns loses verification results and authored_at. Packets that
--   --  were marked authored stay at status 'authoring_in_vsac' with their authored_by.)

BEGIN;

-- 1. Columns and constraints -----------------------------------------------------
ALTER TABLE public.vsac_authoring_packets
  ADD COLUMN IF NOT EXISTS verification_status text        NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS verification        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS verified_at         timestamptz,
  ADD COLUMN IF NOT EXISTS authored_at         timestamptz;

DO $con$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'vsac_authoring_packets_verification_status_chk'
                    AND conrelid = 'public.vsac_authoring_packets'::regclass) THEN
    ALTER TABLE public.vsac_authoring_packets
      ADD CONSTRAINT vsac_authoring_packets_verification_status_chk
      CHECK (verification_status IN ('pending', 'passed', 'failed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'vsac_authoring_packets_verification_shape_chk'
                    AND conrelid = 'public.vsac_authoring_packets'::regclass) THEN
    ALTER TABLE public.vsac_authoring_packets
      ADD CONSTRAINT vsac_authoring_packets_verification_shape_chk
      CHECK (jsonb_typeof(verification) = 'object');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'vsac_authoring_packets_verified_at_chk'
                    AND conrelid = 'public.vsac_authoring_packets'::regclass) THEN
    ALTER TABLE public.vsac_authoring_packets
      ADD CONSTRAINT vsac_authoring_packets_verified_at_chk
      CHECK (verification_status <> 'passed' OR verified_at IS NOT NULL);
  END IF;
END
$con$;

COMMENT ON COLUMN public.vsac_authoring_packets.verification_status IS
  'Background verification of the CURRENT content: pending | passed | failed. Written only by the engine (service_role); reset to pending by trigger on any content edit. Only a passed packet can be authored.';
COMMENT ON COLUMN public.vsac_authoring_packets.verification IS
  'Last verification run: {checked_at, versions:{rxnorm?,snomed?}, source?, checks:[{name,ok,severity,detail}], failures:[text], warnings:[text], last_error?:text}. Deterministic checks only; never an LLM.';
COMMENT ON COLUMN public.vsac_authoring_packets.verified_at IS
  'When verification_status last became passed. NULL otherwise (cleared by the invalidation trigger).';
COMMENT ON COLUMN public.vsac_authoring_packets.authored_at IS
  'When packet_mark_authored recorded that the value set was authored in VSAC.';

CREATE INDEX IF NOT EXISTS vsac_authoring_packets_verification_idx
  ON public.vsac_authoring_packets (verification_status, status);

-- 2. Invalidation trigger --------------------------------------------------------
-- Runs after trg_touch_updated_at and trg_vsac_packets_guard (alphabetical), so a
-- frozen terminal packet is rejected before this ever matters.
CREATE OR REPLACE FUNCTION public.vsac_packets_invalidate_verification()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.verification_status IS NOT DISTINCT FROM OLD.verification_status
     AND (NEW.title               IS DISTINCT FROM OLD.title
       OR NEW.consumer_ref        IS DISTINCT FROM OLD.consumer_ref
       OR NEW.purpose             IS DISTINCT FROM OLD.purpose
       OR NEW.code_system         IS DISTINCT FROM OLD.code_system
       OR NEW.code_system_version IS DISTINCT FROM OLD.code_system_version
       OR NEW.definition_type     IS DISTINCT FROM OLD.definition_type
       OR NEW.grouping_oids       IS DISTINCT FROM OLD.grouping_oids
       OR NEW.codes               IS DISTINCT FROM OLD.codes
       OR NEW.excluded_codes      IS DISTINCT FROM OLD.excluded_codes
       OR NEW.clinical_questions  IS DISTINCT FROM OLD.clinical_questions) THEN
    NEW.verification_status := 'pending';
    NEW.verified_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_vsac_packets_invalidate_verification ON public.vsac_authoring_packets;
CREATE TRIGGER trg_vsac_packets_invalidate_verification BEFORE UPDATE ON public.vsac_authoring_packets
  FOR EACH ROW EXECUTE FUNCTION public.vsac_packets_invalidate_verification();

-- 3. packet_transition: entering authoring_in_vsac requires a pass ----------------
-- Identical to the Phase 1 definition except for the block marked "Phase 1b".
CREATE OR REPLACE FUNCTION public.packet_transition(
  p_packet_id uuid, p_to text, p_actor text, p_note text DEFAULT NULL)
RETURNS public.vsac_authoring_packets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v        public.vsac_authoring_packets;
  actor    text := public._packet_actor(p_actor);
  note     text := nullif(btrim(coalesce(p_note, '')), '');
  allowed  text[];
  undecided int;
  from_status text;
  no_consumer boolean;
  new_notes text;
  rationale text;
BEGIN
  IF note IS NOT NULL AND length(note) > 4000 THEN
    RAISE EXCEPTION 'note is too long (max 4000 characters)';
  END IF;
  IF p_to IS NULL OR p_to NOT IN (
    'draft', 'needs_clinical_decision', 'ready_to_author', 'authoring_in_vsac',
    'submitted_for_steward', 'published', 'imported', 'bound', 'rejected', 'withdrawn') THEN
    RAISE EXCEPTION 'unknown target status %', coalesce(p_to, '(null)');
  END IF;

  v := public._packet_lock(p_packet_id);
  from_status := v.status;

  allowed := CASE v.status
    WHEN 'draft'                   THEN ARRAY['needs_clinical_decision', 'ready_to_author', 'withdrawn']
    WHEN 'needs_clinical_decision' THEN ARRAY['ready_to_author', 'withdrawn']
    WHEN 'ready_to_author'         THEN ARRAY['authoring_in_vsac', 'needs_clinical_decision', 'withdrawn']
    WHEN 'authoring_in_vsac'       THEN ARRAY['submitted_for_steward', 'ready_to_author', 'withdrawn']
    WHEN 'submitted_for_steward'   THEN ARRAY['published', 'authoring_in_vsac', 'rejected']
    WHEN 'published'               THEN ARRAY['imported']
    WHEN 'imported'                THEN ARRAY['bound']
    ELSE ARRAY[]::text[]
  END;
  IF v.status IN ('bound', 'rejected', 'withdrawn') THEN
    RAISE EXCEPTION 'invalid transition: packet % is % (terminal)', v.slug, v.status;
  END IF;
  IF NOT (p_to = ANY (allowed)) THEN
    RAISE EXCEPTION 'invalid transition % -> % (allowed from %: %)',
      v.status, p_to, v.status, array_to_string(allowed, ', ');
  END IF;

  -- Every clinical question must be decided before the packet may be authored.
  IF p_to IN ('ready_to_author', 'authoring_in_vsac') THEN
    SELECT count(*) INTO undecided
      FROM jsonb_array_elements(v.clinical_questions) q
     WHERE jsonb_typeof(q -> 'decision') IS DISTINCT FROM 'string'
        OR btrim(q ->> 'decision') = '';
    IF undecided > 0 THEN
      RAISE EXCEPTION 'cannot move to %: % clinical question(s) are still undecided', p_to, undecided;
    END IF;
  END IF;

  -- Phase 1b: a packet may enter VSAC authoring only if its CURRENT content passed
  -- the background verification (the trigger resets a pass on any content edit).
  IF p_to = 'authoring_in_vsac'
     AND (v.verification_status IS DISTINCT FROM 'passed' OR v.verified_at IS NULL) THEN
    RAISE EXCEPTION 'cannot move to authoring_in_vsac: the packet has not passed background verification (verification status: %)',
      coalesce(v.verification_status, '(none)');
  END IF;

  IF p_to IN ('withdrawn', 'rejected') AND note IS NULL THEN
    RAISE EXCEPTION 'a note (the reason) is required to move to %', p_to;
  END IF;

  IF p_to = 'published' THEN
    IF v.vsac_oid IS NULL OR v.vsac_oid !~ '^[0-9]+(\.[0-9]+)+$' THEN
      RAISE EXCEPTION 'cannot publish: record the VSAC OID first (packet_record_vsac_result)';
    END IF;
    IF nullif(btrim(coalesce(v.vsac_steward, '')), '') IS NULL THEN
      RAISE EXCEPTION 'cannot publish: the VSAC steward who published it is not recorded';
    END IF;
    IF nullif(btrim(coalesce(v.authored_by, '')), '') IS NULL THEN
      RAISE EXCEPTION 'cannot publish: the author is not recorded';
    END IF;
    -- VSAC separates author from steward; so does SPEHR. Names are claimed
    -- free text (no authentication), compared case/whitespace-insensitively.
    IF lower(regexp_replace(btrim(v.vsac_steward), '\s+', ' ', 'g'))
       = lower(regexp_replace(btrim(v.authored_by), '\s+', ' ', 'g')) THEN
      RAISE EXCEPTION 'cannot publish: author (%) and VSAC steward (%) must be different people',
        v.authored_by, v.vsac_steward;
    END IF;
  END IF;

  IF p_to = 'imported' AND v.custom_value_set_id IS NULL THEN
    RAISE EXCEPTION 'cannot mark imported: link the imported value set first (packet_link_import)';
  END IF;

  no_consumer := false;
  IF p_to = 'bound' THEN
    no_consumer := (note IS NOT NULL AND note ~* '^no consumer:\s*\S')
                OR coalesce(v.notes, '') ~* '(^|\n)\s*no consumer:\s*\S';
    IF coalesce(array_length(v.bound_dependency_ids, 1), 0) = 0 AND NOT no_consumer THEN
      RAISE EXCEPTION 'cannot mark bound: bind at least one dependency (packet_link_binding) or pass a note starting "no consumer:" explaining why nothing waits on it';
    END IF;
  END IF;

  -- The note is appended to the packet's notes (not only the audit row), so the
  -- "no consumer:" rule can read it from either place.
  new_notes := v.notes;
  IF note IS NOT NULL THEN
    new_notes := CASE WHEN v.notes IS NULL OR btrim(v.notes) = '' THEN note ELSE v.notes || E'\n' || note END;
  END IF;

  PERFORM set_config('spehr.packet_rpc', 'on', true);
  UPDATE public.vsac_authoring_packets
     SET status = p_to,
         notes = new_notes,
         review_due_at = CASE WHEN p_to = 'bound' THEN now() + interval '365 days' ELSE review_due_at END
   WHERE id = v.id
   RETURNING * INTO v;
  PERFORM set_config('spehr.packet_rpc', '', true);

  IF p_to IN ('published', 'rejected', 'withdrawn') THEN
    rationale := coalesce(note, format('Published in VSAC as %s (version %s); authored by %s; VSAC steward %s.',
                                       v.vsac_oid, coalesce(v.vsac_version, 'unrecorded'), v.authored_by, v.vsac_steward));
    INSERT INTO public.terminology_decisions
      (packet_id, request_id, decision, reason_code, rationale, decided_by, second_reviewer)
    VALUES (v.id, v.request_id, p_to, 'packet_status', rationale, actor,
            CASE WHEN p_to = 'published' THEN v.vsac_steward END);
  END IF;

  -- Mirror to the originating request, inside the same transaction. The column
  -- has no CHECK, so any existing status text is tolerated; finished requests
  -- are left alone.
  IF p_to = 'published' AND v.request_id IS NOT NULL THEN
    UPDATE public.terminology_requests
       SET status = 'authored_in_vsac', updated_at = now()
     WHERE id = v.request_id
       AND coalesce(status, '') NOT IN ('resolved', 'rejected', 'withdrawn', 'superseded', 'authored_in_vsac');
  END IF;

  PERFORM public._packet_audit(v, 'status_changed', actor, note,
    jsonb_build_object('from', from_status, 'to', p_to, 'no_consumer', no_consumer));
  RETURN v;
END;
$$;

-- 4. packet_mark_authored ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.packet_mark_authored(
  p_packet_id uuid, p_author text, p_actor text, p_note text DEFAULT NULL)
RETURNS public.vsac_authoring_packets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v         public.vsac_authoring_packets;
  actor     text := public._packet_actor(p_actor);
  author    text := nullif(btrim(coalesce(p_author, '')), '');
  note      text := nullif(btrim(coalesce(p_note, '')), '');
  undecided int;
  new_notes text;
BEGIN
  IF author IS NULL THEN
    RAISE EXCEPTION 'author is required (who authored the value set in VSAC)';
  END IF;
  IF length(author) > 200 OR author ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'author must be 1-200 printable characters';
  END IF;
  IF note IS NOT NULL AND length(note) > 4000 THEN
    RAISE EXCEPTION 'note is too long (max 4000 characters)';
  END IF;

  v := public._packet_lock(p_packet_id);
  IF v.status <> 'ready_to_author' THEN
    RAISE EXCEPTION 'cannot mark authored: packet % is % (only ready_to_author packets can be marked authored)', v.slug, v.status;
  END IF;
  IF v.verification_status IS DISTINCT FROM 'passed' OR v.verified_at IS NULL THEN
    RAISE EXCEPTION 'cannot mark authored: packet % has not passed background verification (verification status: %)',
      v.slug, coalesce(v.verification_status, '(none)');
  END IF;
  SELECT count(*) INTO undecided
    FROM jsonb_array_elements(v.clinical_questions) q
   WHERE jsonb_typeof(q -> 'decision') IS DISTINCT FROM 'string'
      OR btrim(q ->> 'decision') = '';
  IF undecided > 0 THEN
    RAISE EXCEPTION 'cannot mark authored: % clinical question(s) are still undecided', undecided;
  END IF;

  new_notes := v.notes;
  IF note IS NOT NULL THEN
    new_notes := CASE WHEN v.notes IS NULL OR btrim(v.notes) = '' THEN note ELSE v.notes || E'\n' || note END;
  END IF;

  PERFORM set_config('spehr.packet_rpc', 'on', true);
  UPDATE public.vsac_authoring_packets
     SET status      = 'authoring_in_vsac',
         authored_by = author,
         authored_at = now(),
         notes       = new_notes
   WHERE id = v.id
   RETURNING * INTO v;
  PERFORM set_config('spehr.packet_rpc', '', true);

  PERFORM public._packet_audit(v, 'status_changed', actor, note,
    jsonb_build_object('from', 'ready_to_author', 'to', 'authoring_in_vsac',
                       'authored_by', author, 'via', 'mark_authored'));
  RETURN v;
END;
$$;

-- 5. Grants ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.vsac_packets_invalidate_verification() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.packet_transition(uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.packet_mark_authored(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.packet_transition(uuid, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.packet_mark_authored(uuid, text, text, text) TO anon, authenticated, service_role;

COMMIT;
