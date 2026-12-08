-- Single-operator exception (test phase). VSAC requires the author and the steward to be different people, and spehr
-- mirrors that. While one person does both jobs, a packet may be published with the same name for both only when
--   * system_settings.allow_single_operator_publish is on, and
--   * the packet records why in a note line starting "single operator:".
-- The exception is written to the audit event (single_operator: true) and shown on the packet. Switch the setting off
-- before go-live and the two-person rule applies again. Every other check in packet_transition is unchanged.

ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS allow_single_operator_publish boolean NOT NULL DEFAULT false;
UPDATE public.system_settings SET allow_single_operator_publish = true WHERE id = 1;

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
  single_op boolean := false;
  waiver_on boolean := false;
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
      -- Test-phase exception: one person may do both jobs only when the setting is on AND the packet records why
      -- ("single operator: ..."). Visible on the packet and in the audit; switch the setting off before go-live.
      SELECT coalesce(allow_single_operator_publish, false) INTO waiver_on FROM public.system_settings WHERE id = 1;
      single_op := coalesce(waiver_on, false)
                   AND ((note IS NOT NULL AND note ~* '^single operator:\s*\S')
                        OR coalesce(v.notes, '') ~* '(^|\n)\s*single operator:\s*\S');
      IF NOT single_op THEN
        RAISE EXCEPTION 'cannot publish: author (%) and VSAC steward (%) must be different people (a single-operator exception needs the setting on and a note starting "single operator:")',
          v.authored_by, v.vsac_steward;
      END IF;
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
    jsonb_build_object('from', from_status, 'to', p_to, 'no_consumer', no_consumer, 'single_operator', single_op));
  RETURN v;
END;
$$;
