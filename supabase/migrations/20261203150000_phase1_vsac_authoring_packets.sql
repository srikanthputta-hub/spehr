-- Phase 1: VSAC authoring packets, governed state machine, audit trail.
--
-- NOT APPLIED. Written for review. Apply to `qxyvmvtecnnwqeqaouzh` BEFORE
-- deploying the updated `auto-terminologist-cycle` edge function (the new
-- function inserts into vsac_authoring_packets / audit_events). Until then the
-- old function is unaffected: nothing here changes an existing table's columns,
-- grants or policies.
--
-- Why: SPEHR's owner authors value sets in the VSAC Authoring Tool (there is no
-- VSAC write API), so the dashboard hands the owner an "authoring packet": the
-- exact fields to enter, the validated codes, the deliberate exclusions, and
-- the clinical questions someone must decide first. SPEHR has NO real
-- authentication (every client runs as `anon`), so governance cannot rely on
-- login. It is enforced here instead: clients can only READ the three tables;
-- every write goes through a SECURITY DEFINER RPC that checks the state machine
-- and writes an audit row in the same transaction. Actors are claimed free-text
-- identities, not authenticated ones: the audit trail records WHO WAS CLAIMED,
-- and the author <> steward rule compares those claimed names.
--
-- What it does, in order (additive; every statement is idempotent):
--   1. Three tables: vsac_authoring_packets, terminology_decisions (append-only),
--      audit_events (append-only). RLS on; anon/authenticated get SELECT only
--      (explicitly REVOKEd first, because this project's default privileges
--      would otherwise hand them full DML); service_role gets ALL.
--   2. Triggers: updated_at (existing public.touch_updated_at, same convention
--      as every other table), append-only guards on the two log tables
--      (UPDATE/DELETE/TRUNCATE raise), and a guard on packets that blocks any
--      `status` change outside the RPCs, makes `slug`/`source` immutable and
--      freezes terminal packets (bound / rejected / withdrawn).
--   3. A CHECK on vsac_authoring_packets.codes: every entry must carry
--      validated = true. Unvalidated codes belong in unverified_codes.
--   4. Six RPCs (SECURITY DEFINER, search_path = public, no dynamic SQL):
--      packet_transition, packet_update_fields, packet_record_decision,
--      packet_record_vsac_result, packet_link_import, packet_link_binding.
--      EXECUTE: anon, authenticated, service_role only. Internal helpers
--      (_packet_*) are not executable by clients.
--   5. Seed: the five hand-validated packets (anticoagulants, nsaids,
--      penicillin-class-drugs, sepsis-indicators, high-acuity-ed-presentations),
--      source 'seed', status needs_clinical_decision, plus one audit_events
--      'created' row each. ON CONFLICT (slug) DO NOTHING: re-runs insert and
--      audit nothing.
--
-- Does NOT touch at migration time: terminology_requests, custom_value_sets,
-- value_set_dependencies, seed_codes, or any patient data. At RUNTIME two RPCs
-- write outside the new tables: packet_transition(..., 'published') mirrors
-- status 'authored_in_vsac' onto the packet's request, and packet_link_binding
-- sets value_set_dependencies.value_set_id for the dependencies it binds (the
-- previous values are kept in the audit row's detail.previous_value_set_ids).
--
-- State machine (enforced only in packet_transition):
--   draft                   -> needs_clinical_decision | ready_to_author | withdrawn
--   needs_clinical_decision -> ready_to_author | withdrawn
--   ready_to_author         -> authoring_in_vsac | needs_clinical_decision | withdrawn
--   authoring_in_vsac       -> submitted_for_steward | ready_to_author | withdrawn
--   submitted_for_steward   -> published | authoring_in_vsac | rejected
--   published               -> imported
--   imported                -> bound
--   bound / rejected / withdrawn: terminal
--
-- ROLLBACK (nothing else in the database depends on these objects):
--   DROP FUNCTION IF EXISTS public.packet_link_binding(uuid, uuid[], text, text);
--   DROP FUNCTION IF EXISTS public.packet_link_import(uuid, uuid, text);
--   DROP FUNCTION IF EXISTS public.packet_record_vsac_result(uuid, text, text, text, text, text);
--   DROP FUNCTION IF EXISTS public.packet_record_decision(uuid, text, text, text, text);
--   DROP FUNCTION IF EXISTS public.packet_update_fields(uuid, jsonb, text);
--   DROP FUNCTION IF EXISTS public.packet_transition(uuid, text, text, text);
--   DROP FUNCTION IF EXISTS public._packet_audit(public.vsac_authoring_packets, text, text, text, jsonb);
--   DROP FUNCTION IF EXISTS public._packet_lock(uuid);
--   DROP FUNCTION IF EXISTS public._packet_actor(text);
--   DROP TABLE IF EXISTS public.vsac_authoring_packets;   -- also drops its triggers
--   DROP TABLE IF EXISTS public.terminology_decisions;    -- append-only guard blocks row DELETE, not DROP
--   DROP TABLE IF EXISTS public.audit_events;
--   DROP FUNCTION IF EXISTS public.vsac_packets_guard();
--   DROP FUNCTION IF EXISTS public.log_table_append_only();
--   DROP FUNCTION IF EXISTS public.vsac_packet_codes_valid(jsonb);
--   -- Rows mirrored onto terminology_requests by packet_transition(..., 'published')
--   -- have status 'authored_in_vsac'. Before rolling back, return them to the queue:
--   --   UPDATE public.terminology_requests SET status = 'awaiting_steward'
--   --    WHERE status = 'authored_in_vsac';
--   -- Dependencies bound by packet_link_binding: their previous value_set_id is in
--   -- audit_events.detail->'previous_value_set_ids' (operation 'binding_linked');
--   -- restore from there BEFORE dropping audit_events if any real binding was made.
--   -- (Dropping the tables destroys the audit trail. Export audit_events first if
--   --  any real packet has been worked.)

BEGIN;

-- 0. Preconditions ------------------------------------------------------------
-- public.touch_updated_at() is the repo's shared updated_at trigger function
-- (20260620042902_*.sql). Create it only if some environment lacks it; never
-- redefine it (the live definition has an extra app.skip_patient_triggers guard).
DO $pre$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'touch_updated_at'
  ) THEN
    CREATE FUNCTION public.touch_updated_at()
    RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $fn$
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    $fn$;
  END IF;
END
$pre$;

-- 1. Validation helper (used by a CHECK constraint and by the RPCs) -----------
CREATE OR REPLACE FUNCTION public.vsac_packet_codes_valid(p jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN jsonb_typeof(p) <> 'array' THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p) e
       WHERE jsonb_typeof(e) <> 'object'
          OR jsonb_typeof(e -> 'code') IS DISTINCT FROM 'string'
          OR btrim(e ->> 'code') = ''
          OR (e -> 'validated') IS DISTINCT FROM 'true'::jsonb
    )
  END
$$;

-- 2. Tables --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vsac_authoring_packets (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                 text        NOT NULL,
  request_id           uuid        REFERENCES public.terminology_requests(id) ON DELETE SET NULL,
  source               text        NOT NULL DEFAULT 'manual',
  status               text        NOT NULL DEFAULT 'draft',
  priority             text        NOT NULL DEFAULT 'normal',
  patient_impact       integer     NOT NULL DEFAULT 0,
  title                text        NOT NULL,
  consumer             text,
  consumer_ref         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  purpose              jsonb       NOT NULL DEFAULT '{}'::jsonb,
  code_system          text,
  code_system_version  text,
  definition_type      text        NOT NULL DEFAULT 'extensional',
  grouping_oids        text[]      NOT NULL DEFAULT '{}',
  codes                jsonb       NOT NULL DEFAULT '[]'::jsonb,
  excluded_codes       jsonb       NOT NULL DEFAULT '[]'::jsonb,
  unverified_codes     jsonb       NOT NULL DEFAULT '[]'::jsonb,
  reuse_candidates     jsonb       NOT NULL DEFAULT '[]'::jsonb,
  clinical_questions   jsonb       NOT NULL DEFAULT '[]'::jsonb,
  entry_checklist      jsonb       NOT NULL DEFAULT '[]'::jsonb,
  vsac_oid             text,
  vsac_version         text,
  vsac_steward         text,
  authored_by          text,
  custom_value_set_id  uuid        REFERENCES public.custom_value_sets(id) ON DELETE SET NULL,
  bound_dependency_ids uuid[]      NOT NULL DEFAULT '{}',
  notes                text,
  version              integer     NOT NULL DEFAULT 1,
  review_due_at        timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vsac_authoring_packets_slug_key UNIQUE (slug),
  CONSTRAINT vsac_authoring_packets_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT vsac_authoring_packets_source_chk CHECK (source IN ('seed', 'auto', 'manual')),
  CONSTRAINT vsac_authoring_packets_status_chk CHECK (status IN (
    'draft', 'needs_clinical_decision', 'ready_to_author', 'authoring_in_vsac',
    'submitted_for_steward', 'published', 'imported', 'bound', 'rejected', 'withdrawn')),
  CONSTRAINT vsac_authoring_packets_priority_chk CHECK (priority IN ('error', 'high', 'normal', 'low')),
  CONSTRAINT vsac_authoring_packets_definition_type_chk CHECK (definition_type IN ('extensional', 'intensional', 'grouping')),
  CONSTRAINT vsac_authoring_packets_title_chk CHECK (btrim(title) <> ''),
  CONSTRAINT vsac_authoring_packets_impact_chk CHECK (patient_impact >= 0),
  CONSTRAINT vsac_authoring_packets_oid_chk CHECK (vsac_oid IS NULL OR vsac_oid ~ '^[0-9]+(\.[0-9]+)+$'),
  CONSTRAINT vsac_authoring_packets_shapes_chk CHECK (
    jsonb_typeof(consumer_ref) = 'object' AND jsonb_typeof(purpose) = 'object'
    AND jsonb_typeof(codes) = 'array' AND jsonb_typeof(excluded_codes) = 'array'
    AND jsonb_typeof(unverified_codes) = 'array' AND jsonb_typeof(reuse_candidates) = 'array'
    AND jsonb_typeof(clinical_questions) = 'array' AND jsonb_typeof(entry_checklist) = 'array'),
  -- Nothing unvalidated may ever sit in `codes` (the engine's auto drafts put
  -- seeds in unverified_codes). Holds for every writer, service_role included.
  CONSTRAINT vsac_authoring_packets_codes_validated_chk CHECK (public.vsac_packet_codes_valid(codes))
);

COMMENT ON TABLE public.vsac_authoring_packets IS
  'A value set to author in the VSAC Authoring Tool: purpose fields, validated codes, exclusions, open clinical questions. Read by the dashboard; written ONLY through the packet_* RPCs (anon has SELECT only). Actors are claimed free-text identities (no real authentication).';
COMMENT ON COLUMN public.vsac_authoring_packets.codes IS
  'ONLY codes verified active against the stated code system version, each with validated = true (CHECK-enforced). Seeds and anything unchecked go in unverified_codes.';
COMMENT ON COLUMN public.vsac_authoring_packets.status IS
  'Changed only by packet_transition (guard trigger). See the state machine in migration 20261203150000.';

-- one packet per request
CREATE UNIQUE INDEX IF NOT EXISTS vsac_authoring_packets_request_id_key
  ON public.vsac_authoring_packets (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS vsac_authoring_packets_status_idx
  ON public.vsac_authoring_packets (status, priority, patient_impact DESC);

CREATE TABLE IF NOT EXISTS public.terminology_decisions (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  packet_id       uuid,
  request_id      uuid,
  decision        text        NOT NULL,
  reason_code     text,
  rationale       text        NOT NULL,
  decided_by      text        NOT NULL,
  second_reviewer text,
  decided_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT terminology_decisions_text_chk CHECK (
    btrim(decision) <> '' AND btrim(rationale) <> '' AND btrim(decided_by) <> '')
);
COMMENT ON TABLE public.terminology_decisions IS
  'Append-only record of terminology decisions (clinical questions, publish, reject, withdraw). packet_id/request_id deliberately have no foreign key: a FK action would UPDATE this append-only table.';
CREATE INDEX IF NOT EXISTS terminology_decisions_packet_idx ON public.terminology_decisions (packet_id, decided_at);
CREATE INDEX IF NOT EXISTS terminology_decisions_request_idx ON public.terminology_decisions (request_id) WHERE request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.audit_events (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  data_context text        NOT NULL,
  operation    text        NOT NULL,
  actor        text        NOT NULL,
  notes        text,
  detail       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_events_operation_chk CHECK (operation IN (
    'created', 'status_changed', 'fields_edited', 'decision_recorded',
    'vsac_result_recorded', 'import_linked', 'binding_linked')),
  CONSTRAINT audit_events_text_chk CHECK (btrim(data_context) <> '' AND btrim(actor) <> '')
);
COMMENT ON TABLE public.audit_events IS
  'Append-only audit trail (mirrors VSAC''s audit-log fields: data context, operation, actor, timestamp, notes). Actor is a claimed free-text identity.';
CREATE INDEX IF NOT EXISTS audit_events_context_idx ON public.audit_events (data_context, at DESC);

-- 3. RLS and grants ----------------------------------------------------------------
ALTER TABLE public.vsac_authoring_packets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.terminology_decisions  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events           ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS vsac_packets_select ON public.vsac_authoring_packets;
CREATE POLICY vsac_packets_select ON public.vsac_authoring_packets FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS terminology_decisions_select ON public.terminology_decisions;
CREATE POLICY terminology_decisions_select ON public.terminology_decisions FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS audit_events_select ON public.audit_events;
CREATE POLICY audit_events_select ON public.audit_events FOR SELECT TO anon, authenticated USING (true);

-- This project's default privileges grant anon/authenticated full DML on every
-- new public table, so strip everything first, then grant SELECT back.
REVOKE ALL ON TABLE public.vsac_authoring_packets FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.terminology_decisions  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.audit_events           FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vsac_authoring_packets TO anon, authenticated;
GRANT SELECT ON public.terminology_decisions  TO anon, authenticated;
GRANT SELECT ON public.audit_events           TO anon, authenticated;
GRANT ALL ON public.vsac_authoring_packets TO service_role;
GRANT ALL ON public.terminology_decisions  TO service_role;
GRANT ALL ON public.audit_events           TO service_role;

-- 4. Triggers -------------------------------------------------------------------------
-- updated_at: same convention as every other table (trg_touch_updated_at).
DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.vsac_authoring_packets;
CREATE TRIGGER trg_touch_updated_at BEFORE UPDATE ON public.vsac_authoring_packets
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- Append-only guard for the two log tables.
CREATE OR REPLACE FUNCTION public.log_table_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_append_only ON public.terminology_decisions;
CREATE TRIGGER trg_append_only BEFORE UPDATE OR DELETE ON public.terminology_decisions
  FOR EACH ROW EXECUTE FUNCTION public.log_table_append_only();
DROP TRIGGER IF EXISTS trg_append_only_truncate ON public.terminology_decisions;
CREATE TRIGGER trg_append_only_truncate BEFORE TRUNCATE ON public.terminology_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION public.log_table_append_only();

DROP TRIGGER IF EXISTS trg_append_only ON public.audit_events;
CREATE TRIGGER trg_append_only BEFORE UPDATE OR DELETE ON public.audit_events
  FOR EACH ROW EXECUTE FUNCTION public.log_table_append_only();
DROP TRIGGER IF EXISTS trg_append_only_truncate ON public.audit_events;
CREATE TRIGGER trg_append_only_truncate BEFORE TRUNCATE ON public.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.log_table_append_only();

-- Packet guard: `status` moves only inside the RPCs (they set the
-- transaction-local flag spehr.packet_rpc), slug/source never change, and a
-- terminal packet is frozen except for the two ON DELETE SET NULL foreign keys.
-- (The flag is a guard rail against accidental bypass, not a security
-- boundary: clients cannot run SQL, and anon has no UPDATE grant at all.)
CREATE OR REPLACE FUNCTION public.vsac_packets_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.slug IS DISTINCT FROM OLD.slug OR NEW.source IS DISTINCT FROM OLD.source THEN
    RAISE EXCEPTION 'vsac_authoring_packets.slug and .source are immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND coalesce(current_setting('spehr.packet_rpc', true), '') <> 'on' THEN
    RAISE EXCEPTION 'packet status may only change through packet_transition()';
  END IF;
  IF OLD.status IN ('bound', 'rejected', 'withdrawn')
     AND (to_jsonb(NEW) - 'request_id' - 'custom_value_set_id' - 'updated_at')
         IS DISTINCT FROM (to_jsonb(OLD) - 'request_id' - 'custom_value_set_id' - 'updated_at') THEN
    RAISE EXCEPTION 'packet % is in terminal status % and cannot be modified', OLD.slug, OLD.status;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_vsac_packets_guard ON public.vsac_authoring_packets;
CREATE TRIGGER trg_vsac_packets_guard BEFORE UPDATE ON public.vsac_authoring_packets
  FOR EACH ROW EXECUTE FUNCTION public.vsac_packets_guard();

-- 5. Internal helpers (not callable by clients) ----------------------------------
CREATE OR REPLACE FUNCTION public._packet_actor(p_actor text)
RETURNS text
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE v text := btrim(coalesce(p_actor, ''));
BEGIN
  IF v = '' OR length(v) > 120 OR v ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'actor is required (1-120 printable characters)';
  END IF;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public._packet_lock(p_packet_id uuid)
RETURNS public.vsac_authoring_packets
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE v public.vsac_authoring_packets;
BEGIN
  IF p_packet_id IS NULL THEN
    RAISE EXCEPTION 'packet id is required';
  END IF;
  SELECT * INTO v FROM public.vsac_authoring_packets WHERE id = p_packet_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'packet % not found', p_packet_id;
  END IF;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public._packet_audit(
  p public.vsac_authoring_packets, p_operation text, p_actor text, p_notes text, p_detail jsonb)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  INSERT INTO public.audit_events (data_context, operation, actor, notes, detail)
  VALUES ('vsac_packet:' || p.slug, p_operation, p_actor, p_notes,
          coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('packet_id', p.id, 'status', p.status, 'version', p.version));
$$;

-- 6. RPCs -------------------------------------------------------------------------------

-- 6a. packet_transition: the ONLY path that changes `status`.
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

-- 6b. packet_update_fields: whitelisted, validated field edits; bumps version.
CREATE OR REPLACE FUNCTION public.packet_update_fields(
  p_packet_id uuid, p_patch jsonb, p_actor text)
RETURNS public.vsac_authoring_packets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v        public.vsac_authoring_packets;
  actor    text := public._packet_actor(p_actor);
  old_row  public.vsac_authoring_packets;
  bad_keys text[];
  k        text;
  allowed_keys constant text[] := ARRAY['title', 'consumer', 'consumer_ref', 'purpose', 'code_system',
    'code_system_version', 'definition_type', 'grouping_oids', 'codes', 'excluded_codes',
    'unverified_codes', 'reuse_candidates', 'entry_checklist', 'notes', 'priority'];
  before_after jsonb;
BEGIN
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'patch must be a JSON object';
  END IF;
  IF p_patch = '{}'::jsonb THEN
    RAISE EXCEPTION 'patch is empty';
  END IF;
  IF length(p_patch::text) > 2000000 THEN
    RAISE EXCEPTION 'patch is too large (max 2,000,000 characters)';
  END IF;
  SELECT array_agg(key ORDER BY key) INTO bad_keys
    FROM jsonb_object_keys(p_patch) AS key WHERE NOT (key = ANY (allowed_keys));
  IF bad_keys IS NOT NULL THEN
    RAISE EXCEPTION 'field(s) not editable through packet_update_fields: %', array_to_string(bad_keys, ', ');
  END IF;

  v := public._packet_lock(p_packet_id);
  IF v.status NOT IN ('draft', 'needs_clinical_decision', 'ready_to_author') THEN
    RAISE EXCEPTION 'packet % is % and its fields can no longer be edited', v.slug, v.status;
  END IF;
  old_row := v;

  -- scalar text fields (null clears the optional ones)
  IF p_patch ? 'title' THEN
    IF jsonb_typeof(p_patch -> 'title') <> 'string' OR btrim(p_patch ->> 'title') = '' OR length(p_patch ->> 'title') > 300 THEN
      RAISE EXCEPTION 'title must be a non-empty string of at most 300 characters';
    END IF;
  END IF;
  FOREACH k IN ARRAY ARRAY['consumer', 'code_system', 'code_system_version', 'notes'] LOOP
    IF p_patch ? k AND (jsonb_typeof(p_patch -> k) NOT IN ('string', 'null') OR length(coalesce(p_patch ->> k, '')) > 20000) THEN
      RAISE EXCEPTION '% must be a string (or null) of at most 20000 characters', k;
    END IF;
  END LOOP;
  IF p_patch ? 'priority' AND coalesce(p_patch ->> 'priority', '') NOT IN ('error', 'high', 'normal', 'low') THEN
    RAISE EXCEPTION 'priority must be one of error, high, normal, low';
  END IF;
  IF p_patch ? 'definition_type' AND coalesce(p_patch ->> 'definition_type', '') NOT IN ('extensional', 'intensional', 'grouping') THEN
    RAISE EXCEPTION 'definition_type must be one of extensional, intensional, grouping';
  END IF;

  -- objects
  IF p_patch ? 'consumer_ref' AND jsonb_typeof(p_patch -> 'consumer_ref') <> 'object' THEN
    RAISE EXCEPTION 'consumer_ref must be a JSON object';
  END IF;
  IF p_patch ? 'purpose' THEN
    IF jsonb_typeof(p_patch -> 'purpose') <> 'object' THEN
      RAISE EXCEPTION 'purpose must be a JSON object';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_each(p_patch -> 'purpose') e
       WHERE e.key NOT IN ('clinical_focus', 'data_element_scope', 'inclusion_criteria', 'exclusion_criteria')
          OR jsonb_typeof(e.value) NOT IN ('string', 'null')
    ) THEN
      RAISE EXCEPTION 'purpose may only contain the string fields clinical_focus, data_element_scope, inclusion_criteria, exclusion_criteria';
    END IF;
  END IF;

  -- arrays
  FOREACH k IN ARRAY ARRAY['codes', 'excluded_codes', 'unverified_codes', 'reuse_candidates', 'entry_checklist', 'grouping_oids'] LOOP
    IF p_patch ? k AND (jsonb_typeof(p_patch -> k) <> 'array' OR jsonb_array_length(p_patch -> k) > 5000) THEN
      RAISE EXCEPTION '% must be a JSON array of at most 5000 entries', k;
    END IF;
  END LOOP;
  IF p_patch ? 'codes' AND NOT public.vsac_packet_codes_valid(p_patch -> 'codes') THEN
    RAISE EXCEPTION 'every entry in codes must be an object with a non-empty code and validated = true; put unchecked codes in unverified_codes';
  END IF;
  IF p_patch ? 'excluded_codes' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_patch -> 'excluded_codes') e
     WHERE jsonb_typeof(e) <> 'object'
        OR jsonb_typeof(e -> 'display') IS DISTINCT FROM 'string' OR btrim(e ->> 'display') = ''
        OR jsonb_typeof(e -> 'reason') IS DISTINCT FROM 'string' OR btrim(e ->> 'reason') = ''
  ) THEN
    RAISE EXCEPTION 'every entry in excluded_codes needs a display and a reason';
  END IF;
  IF p_patch ? 'unverified_codes' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_patch -> 'unverified_codes') e
     WHERE jsonb_typeof(e) <> 'object'
        OR jsonb_typeof(e -> 'display') IS DISTINCT FROM 'string' OR btrim(e ->> 'display') = ''
  ) THEN
    RAISE EXCEPTION 'every entry in unverified_codes needs a display';
  END IF;
  IF p_patch ? 'reuse_candidates' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_patch -> 'reuse_candidates') e
     WHERE jsonb_typeof(e) <> 'object'
        OR jsonb_typeof(e -> 'oid') IS DISTINCT FROM 'string' OR (e ->> 'oid') !~ '^[0-9]+(\.[0-9]+)+$'
        OR jsonb_typeof(e -> 'name') IS DISTINCT FROM 'string' OR btrim(e ->> 'name') = ''
  ) THEN
    RAISE EXCEPTION 'every entry in reuse_candidates needs a valid OID and a name';
  END IF;
  IF p_patch ? 'entry_checklist' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_patch -> 'entry_checklist') e
     WHERE jsonb_typeof(e) <> 'string' OR btrim(e #>> '{}') = ''
  ) THEN
    RAISE EXCEPTION 'entry_checklist must be an array of non-empty strings';
  END IF;
  IF p_patch ? 'grouping_oids' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_patch -> 'grouping_oids') e
     WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[0-9]+(\.[0-9]+)+$'
  ) THEN
    RAISE EXCEPTION 'grouping_oids must be an array of OIDs';
  END IF;

  UPDATE public.vsac_authoring_packets SET
    title               = CASE WHEN p_patch ? 'title' THEN btrim(p_patch ->> 'title') ELSE title END,
    consumer            = CASE WHEN p_patch ? 'consumer' THEN nullif(btrim(coalesce(p_patch ->> 'consumer', '')), '') ELSE consumer END,
    consumer_ref        = CASE WHEN p_patch ? 'consumer_ref' THEN p_patch -> 'consumer_ref' ELSE consumer_ref END,
    purpose             = CASE WHEN p_patch ? 'purpose' THEN p_patch -> 'purpose' ELSE purpose END,
    code_system         = CASE WHEN p_patch ? 'code_system' THEN nullif(btrim(coalesce(p_patch ->> 'code_system', '')), '') ELSE code_system END,
    code_system_version = CASE WHEN p_patch ? 'code_system_version' THEN nullif(btrim(coalesce(p_patch ->> 'code_system_version', '')), '') ELSE code_system_version END,
    definition_type     = CASE WHEN p_patch ? 'definition_type' THEN p_patch ->> 'definition_type' ELSE definition_type END,
    grouping_oids       = CASE WHEN p_patch ? 'grouping_oids' THEN ARRAY(SELECT jsonb_array_elements_text(p_patch -> 'grouping_oids')) ELSE grouping_oids END,
    codes               = CASE WHEN p_patch ? 'codes' THEN p_patch -> 'codes' ELSE codes END,
    excluded_codes      = CASE WHEN p_patch ? 'excluded_codes' THEN p_patch -> 'excluded_codes' ELSE excluded_codes END,
    unverified_codes    = CASE WHEN p_patch ? 'unverified_codes' THEN p_patch -> 'unverified_codes' ELSE unverified_codes END,
    reuse_candidates    = CASE WHEN p_patch ? 'reuse_candidates' THEN p_patch -> 'reuse_candidates' ELSE reuse_candidates END,
    entry_checklist     = CASE WHEN p_patch ? 'entry_checklist' THEN p_patch -> 'entry_checklist' ELSE entry_checklist END,
    notes               = CASE WHEN p_patch ? 'notes' THEN nullif(btrim(coalesce(p_patch ->> 'notes', '')), '') ELSE notes END,
    priority            = CASE WHEN p_patch ? 'priority' THEN p_patch ->> 'priority' ELSE priority END,
    version             = version + 1
  WHERE id = v.id
  RETURNING * INTO v;

  SELECT jsonb_build_object(
           'keys', jsonb_agg(key ORDER BY key),
           'before', jsonb_object_agg(key, to_jsonb(old_row) -> key),
           'after',  jsonb_object_agg(key, to_jsonb(v) -> key),
           'from_version', old_row.version, 'to_version', v.version)
    INTO before_after
    FROM jsonb_object_keys(p_patch) AS key;

  PERFORM public._packet_audit(v, 'fields_edited', actor, NULL, before_after);
  RETURN v;
END;
$$;

-- 6c. packet_record_decision: answers one clinical question; logs a decision row.
CREATE OR REPLACE FUNCTION public.packet_record_decision(
  p_packet_id uuid, p_question_id text, p_decision text, p_rationale text, p_actor text)
RETURNS public.vsac_authoring_packets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v         public.vsac_authoring_packets;
  actor     text := public._packet_actor(p_actor);
  qid       text := btrim(coalesce(p_question_id, ''));
  decision  text := btrim(coalesce(p_decision, ''));
  rationale text := btrim(coalesce(p_rationale, ''));
  matches   int;
  idx       int;
  decision_id uuid;
  remaining int;
BEGIN
  IF qid = '' THEN RAISE EXCEPTION 'question id is required'; END IF;
  IF decision = '' OR length(decision) > 2000 THEN
    RAISE EXCEPTION 'decision is required (max 2000 characters)';
  END IF;
  IF rationale = '' OR length(rationale) > 4000 THEN
    RAISE EXCEPTION 'rationale is required (max 4000 characters)';
  END IF;

  v := public._packet_lock(p_packet_id);
  IF v.status NOT IN ('draft', 'needs_clinical_decision', 'ready_to_author') THEN
    RAISE EXCEPTION 'packet % is % and its clinical questions can no longer be decided', v.slug, v.status;
  END IF;

  SELECT count(*), min(ord) - 1 INTO matches, idx
    FROM jsonb_array_elements(v.clinical_questions) WITH ORDINALITY AS t(q, ord)
   WHERE t.q ->> 'id' = qid;
  IF matches = 0 THEN
    RAISE EXCEPTION 'packet % has no clinical question with id %', v.slug, qid;
  ELSIF matches > 1 THEN
    RAISE EXCEPTION 'packet % has more than one clinical question with id %', v.slug, qid;
  END IF;

  UPDATE public.vsac_authoring_packets
     SET clinical_questions = jsonb_set(
           clinical_questions, ARRAY[idx::text],
           (clinical_questions -> idx) || jsonb_build_object(
             'decision', decision,
             'rationale', rationale,
             'decided_by', actor,
             'decided_at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
   WHERE id = v.id
   RETURNING * INTO v;

  INSERT INTO public.terminology_decisions (packet_id, request_id, decision, reason_code, rationale, decided_by)
  VALUES (v.id, v.request_id, decision, 'clinical_question:' || qid, rationale, actor)
  RETURNING id INTO decision_id;

  SELECT count(*) INTO remaining
    FROM jsonb_array_elements(v.clinical_questions) q
   WHERE jsonb_typeof(q -> 'decision') IS DISTINCT FROM 'string' OR btrim(q ->> 'decision') = '';

  PERFORM public._packet_audit(v, 'decision_recorded', actor, rationale,
    jsonb_build_object('question_id', qid, 'decision', decision, 'decision_row_id', decision_id,
                       'questions_still_undecided', remaining));
  RETURN v;
END;
$$;

-- 6d. packet_record_vsac_result: what VSAC assigned (the owner types it in).
CREATE OR REPLACE FUNCTION public.packet_record_vsac_result(
  p_packet_id uuid, p_oid text, p_version text, p_steward text, p_author text, p_actor text)
RETURNS public.vsac_authoring_packets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v       public.vsac_authoring_packets;
  actor   text := public._packet_actor(p_actor);
  oid_    text := btrim(coalesce(p_oid, ''));
  ver     text := nullif(btrim(coalesce(p_version, '')), '');
  steward text := nullif(btrim(coalesce(p_steward, '')), '');
  author  text := nullif(btrim(coalesce(p_author, '')), '');
BEGIN
  IF oid_ !~ '^[0-9]+(\.[0-9]+)+$' THEN
    RAISE EXCEPTION 'invalid VSAC OID %: expected digits separated by dots, e.g. 2.16.840.1.113762.1.4.1234.5', oid_;
  END IF;
  IF length(coalesce(ver, '')) > 64 OR length(coalesce(steward, '')) > 200 OR length(coalesce(author, '')) > 200 THEN
    RAISE EXCEPTION 'version, steward or author is too long';
  END IF;

  v := public._packet_lock(p_packet_id);
  IF v.status NOT IN ('authoring_in_vsac', 'submitted_for_steward') THEN
    RAISE EXCEPTION 'packet % is %: VSAC results can only be recorded while authoring_in_vsac or submitted_for_steward', v.slug, v.status;
  END IF;

  UPDATE public.vsac_authoring_packets
     SET vsac_oid     = oid_,
         vsac_version = coalesce(ver, vsac_version),
         vsac_steward = coalesce(steward, vsac_steward),
         authored_by  = coalesce(author, authored_by)
   WHERE id = v.id
   RETURNING * INTO v;

  PERFORM public._packet_audit(v, 'vsac_result_recorded', actor, NULL,
    jsonb_build_object('vsac_oid', v.vsac_oid, 'vsac_version', v.vsac_version,
                       'vsac_steward', v.vsac_steward, 'authored_by', v.authored_by));
  RETURN v;
END;
$$;

-- 6e. packet_link_import: which SPEHR value set was imported from that OID.
-- Does not change status: follow with packet_transition(..., 'imported').
CREATE OR REPLACE FUNCTION public.packet_link_import(
  p_packet_id uuid, p_value_set_id uuid, p_actor text)
RETURNS public.vsac_authoring_packets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v     public.vsac_authoring_packets;
  actor text := public._packet_actor(p_actor);
  cvs   record;
BEGIN
  IF p_value_set_id IS NULL THEN
    RAISE EXCEPTION 'value set id is required';
  END IF;
  v := public._packet_lock(p_packet_id);
  IF v.status <> 'published' THEN
    RAISE EXCEPTION 'packet % is %: an import can only be linked while published', v.slug, v.status;
  END IF;
  SELECT id, name, status, oid INTO cvs FROM public.custom_value_sets WHERE id = p_value_set_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'custom value set % not found', p_value_set_id;
  END IF;
  IF cvs.oid IS NOT NULL AND v.vsac_oid IS NOT NULL AND btrim(cvs.oid) <> v.vsac_oid THEN
    RAISE EXCEPTION 'value set % has OID % but the packet was published as %', cvs.name, cvs.oid, v.vsac_oid;
  END IF;

  UPDATE public.vsac_authoring_packets SET custom_value_set_id = p_value_set_id WHERE id = v.id RETURNING * INTO v;

  PERFORM public._packet_audit(v, 'import_linked', actor, NULL,
    jsonb_build_object('custom_value_set_id', cvs.id, 'value_set_name', cvs.name,
                       'value_set_status', cvs.status, 'value_set_oid', cvs.oid));
  RETURN v;
END;
$$;

-- 6f. packet_link_binding: binds the listed value_set_dependencies rows to the
-- packet's imported value set (sets value_set_dependencies.value_set_id =
-- custom_value_set_id; this function is SECURITY DEFINER so clients never write
-- that table) and records them in bound_dependency_ids (REPLACES the list; rows
-- dropped from the list are not un-bound). Does not change status: follow with
-- packet_transition(..., 'bound'). An empty list is allowed only with a note
-- starting "no consumer:".
CREATE OR REPLACE FUNCTION public.packet_link_binding(
  p_packet_id uuid, p_dependency_ids uuid[], p_actor text, p_note text DEFAULT NULL)
RETURNS public.vsac_authoring_packets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v       public.vsac_authoring_packets;
  actor   text := public._packet_actor(p_actor);
  note    text := nullif(btrim(coalesce(p_note, '')), '');
  ids     uuid[];
  missing uuid[];
  changed jsonb;
  new_notes text;
BEGIN
  IF p_dependency_ids IS NULL THEN
    RAISE EXCEPTION 'dependency ids are required (an empty array is allowed only with a "no consumer:" note)';
  END IF;
  IF note IS NOT NULL AND length(note) > 4000 THEN
    RAISE EXCEPTION 'note is too long (max 4000 characters)';
  END IF;
  IF array_length(p_dependency_ids, 1) > 100 THEN
    RAISE EXCEPTION 'too many dependency ids (max 100)';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_dependency_ids) x WHERE x IS NULL) THEN
    RAISE EXCEPTION 'dependency ids must not contain null';
  END IF;
  ids := ARRAY(SELECT DISTINCT x FROM unnest(p_dependency_ids) x ORDER BY x);

  v := public._packet_lock(p_packet_id);
  IF v.status <> 'imported' THEN
    RAISE EXCEPTION 'packet % is %: a binding can only be linked while imported', v.slug, v.status;
  END IF;

  IF coalesce(array_length(ids, 1), 0) = 0 THEN
    IF note IS NULL OR note !~* '^no consumer:\s*\S' THEN
      RAISE EXCEPTION 'no dependencies given: pass a note starting "no consumer:" explaining why nothing waits on this value set';
    END IF;
  ELSE
    IF v.custom_value_set_id IS NULL THEN
      RAISE EXCEPTION 'packet % has no imported value set yet: link the import first (packet_link_import)', v.slug;
    END IF;
    SELECT array_agg(x) INTO missing
      FROM unnest(ids) x WHERE NOT EXISTS (SELECT 1 FROM public.value_set_dependencies d WHERE d.id = x);
    IF missing IS NOT NULL THEN
      RAISE EXCEPTION 'value_set_dependencies row(s) not found: %', array_to_string(missing, ', ');
    END IF;
  END IF;

  -- Point each dependency at the imported value set; remember what it pointed at before.
  WITH prev AS (
    SELECT d.id, d.value_set_id AS previous FROM public.value_set_dependencies d
     WHERE d.id = ANY (ids) AND d.value_set_id IS DISTINCT FROM v.custom_value_set_id FOR UPDATE
  ), upd AS (
    UPDATE public.value_set_dependencies d SET value_set_id = v.custom_value_set_id
      FROM prev WHERE d.id = prev.id
    RETURNING d.id
  )
  SELECT coalesce(jsonb_object_agg(prev.id, to_jsonb(prev.previous)), '{}'::jsonb) INTO changed
    FROM prev JOIN upd ON upd.id = prev.id;

  new_notes := v.notes;
  IF note IS NOT NULL AND note ~* '^no consumer:\s*\S' THEN
    new_notes := CASE WHEN v.notes IS NULL OR btrim(v.notes) = '' THEN note ELSE v.notes || E'\n' || note END;
  END IF;

  UPDATE public.vsac_authoring_packets
     SET bound_dependency_ids = ids, notes = new_notes
   WHERE id = v.id RETURNING * INTO v;

  PERFORM public._packet_audit(v, 'binding_linked', actor, note,
    jsonb_build_object('dependency_ids', to_jsonb(ids),
                       'custom_value_set_id', v.custom_value_set_id,
                       'previous_value_set_ids', changed));
  RETURN v;
END;
$$;

-- 7. Function privileges ----------------------------------------------------------------
-- New functions are executable by PUBLIC and (via this project's default
-- privileges) by anon/authenticated, so revoke explicitly. Clients get the six
-- RPCs only; helpers and trigger functions stay internal.
REVOKE ALL ON FUNCTION public._packet_actor(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._packet_lock(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._packet_audit(public.vsac_authoring_packets, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vsac_packets_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.log_table_append_only() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.packet_transition(uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.packet_update_fields(uuid, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.packet_record_decision(uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.packet_record_vsac_result(uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.packet_link_import(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.packet_link_binding(uuid, uuid[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.packet_transition(uuid, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.packet_update_fields(uuid, jsonb, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.packet_record_decision(uuid, text, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.packet_record_vsac_result(uuid, text, text, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.packet_link_import(uuid, uuid, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.packet_link_binding(uuid, uuid[], text, text) TO anon, authenticated, service_role;

-- 8. Seed: the five hand-validated packets -----------------------------------------------
-- Source: reports/VSAC authoring packets.md (2026-12-03). Codes were checked
-- one by one (RxNav, RxNorm 2026-11-02; tx.fhir.org, SNOMED CT International
-- 20260701). Nothing below was added, removed or altered by hand. Each packet
-- has open clinical questions, so each starts at needs_clinical_decision.
-- ON CONFLICT (slug) DO NOTHING: a re-run inserts (and audits) nothing.

-- 1. Anticoagulants: 30 validated code(s), 3 open clinical question(s)
WITH ins AS (
  INSERT INTO public.vsac_authoring_packets
    (slug, source, status, priority, patient_impact, title, consumer, consumer_ref, purpose,
     code_system, code_system_version, definition_type, grouping_oids, codes, excluded_codes,
     unverified_codes, reuse_candidates, clinical_questions, entry_checklist, notes)
  VALUES (
    $t$anticoagulants$t$, 'seed', 'needs_clinical_decision', 'normal', 0,
    $t$Anticoagulants$t$, $t$Safety Rule 2 - anticoagulant bleed risk (Safety Alerts Engine)$t$,
    $cr${"dependency_names":["Anticoagulants"],"dependency_ids":["c7c385cd-420c-49b7-8b7e-db17c281f95c"],"files":["src/lib/safety-alerts-engine.ts:L515-L541","supabase/functions/_shared/safety-alerts-matching.ts:L80 (extensionalContains: exact string equality on the extensional code list)"],"verification":"an apixaban order plus an NSAID order should fire Safety Rule 2."}$cr$::jsonb,
    $pu${"clinical_focus":"Systemic anticoagulant drugs at ingredient level, for bleeding-risk decision support when two anticoagulants, or an anticoagulant and an NSAID, are active together.","data_element_scope":"Medication order or active medication; matched on the ordered RxNorm ingredient or precise-ingredient code.","inclusion_criteria":"RxNorm IN and PIN concepts for vitamin K antagonists, direct oral anticoagulants (factor Xa and direct thrombin inhibitors), unfractionated heparin, low-molecular-weight heparins, fondaparinux, and parenteral direct thrombin inhibitors.","exclusion_criteria":"Antiplatelet agents (aspirin, P2Y12 inhibitors), thrombolytics, clinical-drug (SCD/SBD) and pack concepts, and non-US-marketed forms."}$pu$::jsonb,
    $t$RxNorm$t$, $t$RxNorm 2026-11-02$t$, $t$extensional$t$, '{}',
    $co$[{"code":"1364430","display":"apixaban","tty":"IN","validated":true},{"code":"1114195","display":"rivaroxaban","tty":"IN","validated":true},{"code":"1037042","display":"dabigatran etexilate","tty":"IN","validated":true},{"code":"1037041","display":"dabigatran etexilate mesylate","tty":"PIN","validated":true},{"code":"1599538","display":"edoxaban","tty":"IN","validated":true},{"code":"1599564","display":"edoxaban tosylate","tty":"PIN","validated":true},{"code":"11289","display":"warfarin","tty":"IN","validated":true},{"code":"114194","display":"warfarin sodium","tty":"PIN","validated":true},{"code":"82118","display":"warfarin potassium","tty":"PIN","validated":true},{"code":"5224","display":"heparin","tty":"IN","validated":true},{"code":"9877","display":"heparin sodium","tty":"PIN","validated":true},{"code":"20044","display":"heparin calcium","tty":"PIN","validated":true},{"code":"235473","display":"heparin, porcine","tty":"PIN","validated":true},{"code":"314659","display":"heparin sodium, porcine","tty":"PIN","validated":true},{"code":"1856273","display":"heparin, bovine","tty":"PIN","validated":true},{"code":"236025","display":"heparin sodium, bovine","tty":"PIN","validated":true},{"code":"67108","display":"enoxaparin","tty":"IN","validated":true},{"code":"221095","display":"enoxaparin sodium","tty":"PIN","validated":true},{"code":"67109","display":"dalteparin","tty":"IN","validated":true},{"code":"82137","display":"dalteparin sodium","tty":"PIN","validated":true},{"code":"69646","display":"tinzaparin","tty":"IN","note":"Reported as no longer US-marketed (an inference, not checked). See clinical question q3.","validated":true},{"code":"104466","display":"tinzaparin sodium","tty":"PIN","note":"Reported as no longer US-marketed (an inference, not checked). See clinical question q3.","validated":true},{"code":"235995","display":"tinzaparin sodium,porcine","tty":"PIN","note":"Reported as no longer US-marketed (an inference, not checked). See clinical question q3.","validated":true},{"code":"321208","display":"fondaparinux","tty":"IN","validated":true},{"code":"322154","display":"fondaparinux sodium","tty":"PIN","validated":true},{"code":"15202","display":"argatroban","tty":"IN","validated":true},{"code":"1546207","display":"argatroban anhydrous","tty":"PIN","validated":true},{"code":"60819","display":"bivalirudin","tty":"IN","validated":true},{"code":"2380556","display":"bivalirudin trifluoroacetate","tty":"PIN","validated":true},{"code":"114934","display":"desirudin","tty":"IN","note":"Reported as no longer US-marketed (an inference, not checked). See clinical question q3.","validated":true}]$co$::jsonb,
    $ex$[{"code":"1191","display":"aspirin","reason":"Antiplatelet, not an anticoagulant. See clinical question q1."},{"code":"32968","display":"clopidogrel","reason":"Antiplatelet, not an anticoagulant. See clinical question q1."},{"code":"236991","display":"clopidogrel bisulfate","reason":"Antiplatelet, not an anticoagulant. See clinical question q1."},{"code":"613391","display":"prasugrel","reason":"Antiplatelet, not an anticoagulant. See clinical question q1."},{"code":"1364435","display":"apixaban 2.5 MG Oral Tablet","reason":"SCD/SBD (clinical-drug) form; SPEHR orders at ingredient (IN) level, so only ingredient and precise-ingredient codes belong here."}]$ex$::jsonb,
    $un$[]$un$::jsonb,
    $ru$[{"oid":"2.16.840.1.113762.1.4.1021.9","name":"Anticoagulant ingredient specific","steward":"TJC EH Steward","code_system":"RxNorm","expansion_size":10,"fit":"stopgap","note":"Extensional, 10 ingredient codes (mirror version 20170811). Matches SPEHR's granularity and contains apixaban 1364430, but lacks edoxaban, bivalirudin, desirudin and all salt (PIN) forms, and its currency could not be confirmed. An acceptable stopgap import if it is still Active in VSAC."},{"oid":"2.16.840.1.113762.1.4.1206.19","name":"Anticoagulant Medications","code_system":"RxNorm","fit":"not_a_fit","note":"eCQM 2026. Its inclusion criteria list clopidogrel and prasugrel, which are antiplatelets. Not a fit unless antiplatelets are deliberately wanted in."},{"oid":"2.16.840.1.113762.1.4.1147.130","name":"Anticoagulants for VTE Prophylaxis","code_system":"RxNorm","expansion_size":16,"fit":"not_a_fit","note":"Already imported in SPEHR. 16 SCD-level codes, VTE prophylaxis only; contains no code SPEHR orders, so binding it to Anticoagulants would not fire Rule 2 for apixaban."}]$ru$::jsonb,
    $cq$[{"id":"q1","question":"Antiplatelets. SPEHR's most common real combination is apixaban (79 orders) with aspirin (92 orders) or clopidogrel bisulfate (10 orders). Leaving antiplatelets out means Rule 2 never fires on these combinations, although clinically they do raise bleeding risk. Should antiplatelets be covered, and where?","options":["Add antiplatelets to this set (the name 'Anticoagulants' then becomes inaccurate)","Add aspirin to the NSAIDs set (see the NSAIDs packet)","Author a separate 'Antiplatelet Agents' set and extend Rule 2 to read it (a code change)"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q2","question":"Heparin flushes. At ingredient level, low-dose heparin line flushes match too. Is that acceptable, or does Rule 2 need dose or route logic?","options":["Accept flush matches","Add dose or route logic to Rule 2 (a code change)"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q3","question":"Desirudin and tinzaparin are no longer US-marketed (an inference, not checked). Keep them for completeness or drop them?","options":["Keep for completeness","Drop them"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null}]$cq$::jsonb,
    $ec$["Open the VSAC Authoring Tool and sign in with your VSAC author account.","Reuse check first. Open each of these in VSAC and confirm it is still Active and maintained before deciding to import it instead of authoring: 2.16.840.1.113762.1.4.1021.9 \"Anticoagulant ingredient specific\" (stopgap); 2.16.840.1.113762.1.4.1206.19 \"Anticoagulant Medications\" (not a fit); 2.16.840.1.113762.1.4.1147.130 \"Anticoagulants for VTE Prophylaxis\" (not a fit).","Do not start authoring until the 3 open clinical question(s) in this packet are decided (q1, q2, q3). The answers can change which codes belong in the set.","Create a new value set named exactly \"Anticoagulants\".","Choose your steward organization. The steward who approves and publishes must be a different person from the author.","Enter the Clinical Focus purpose field exactly as written here: Systemic anticoagulant drugs at ingredient level, for bleeding-risk decision support when two anticoagulants, or an anticoagulant and an NSAID, are active together.","Enter the Data Element Scope purpose field exactly as written here: Medication order or active medication; matched on the ordered RxNorm ingredient or precise-ingredient code.","Enter the Inclusion Criteria purpose field exactly as written here: RxNorm IN and PIN concepts for vitamin K antagonists, direct oral anticoagulants (factor Xa and direct thrombin inhibitors), unfractionated heparin, low-molecular-weight heparins, fondaparinux, and parenteral direct thrombin inhibitors.","Enter the Exclusion Criteria purpose field exactly as written here: Antiplatelet agents (aspirin, P2Y12 inhibitors), thrombolytics, clinical-drug (SCD/SBD) and pack concepts, and non-US-marketed forms.","Set the code system to RxNorm (RxNorm 2026-11-02).","Set the definition type to Extensional: every code is added explicitly.","Add the 30 validated code(s) listed under Codes in this packet (13 IN, 17 PIN). Copy each code and display exactly as shown.","Do NOT add these deliberately excluded codes: 1191 aspirin (Antiplatelet, not an anticoagulant. See clinical question q1); 32968 clopidogrel (Antiplatelet, not an anticoagulant. See clinical question q1); 236991 clopidogrel bisulfate (Antiplatelet, not an anticoagulant. See clinical question q1); 613391 prasugrel (Antiplatelet, not an anticoagulant. See clinical question q1); 1364435 apixaban 2.5 MG Oral Tablet (SCD/SBD (clinical-drug) form; SPEHR orders at ingredient (IN) level, so only ingredient and precise-ingredient codes belong here).","Let VSAC validate the code list. VSAC re-validates every code against the current code system release; anything it flags overrides this packet, so correct the packet and tell the steward.","Save the value set and submit it to your steward for review and publication.","When VSAC assigns the OID and the steward publishes, record the OID, version, steward and author on this packet in SPEHR. SPEHR refuses to mark it published if the author and the steward are the same person.","In SPEHR's Value Set Library, import the value set by OID. Confirm the imported name matches \"Anticoagulants\" exactly; SPEHR links dependencies by exact name, so if it differs bind it by hand.","Promote the imported draft to published after clinical review, then bind it to the waiting consumer(s): Anticoagulants.","Prove it works with a seeded test patient: an apixaban order plus an NSAID order should fire Safety Rule 2."]$ec$::jsonb,
    $t$Seeded from reports/VSAC authoring packets.md (2026-12-03). Recommendation: author the set below. Codes are ingredient-level (IN plus PIN) because SPEHR matches by exact string equality on medication_orders.rxnorm_code, which holds mixed IN/PIN codes; SCD-level VSAC sets match none of them. Order counts in the packet (apixaban 79, aspirin 92, clopidogrel bisulfate 10) are orders, not distinct patients, so patient_impact is left at 0 until measured. VSAC-side facts (OIDs, stewards, expansion sizes) come from public mirrors of VSAC content (mostly 2017-2022 snapshots) and the eCQI Resource Center; open every reuse OID in VSAC and confirm it is still Active and maintained before importing it.$t$
  )
  ON CONFLICT (slug) DO NOTHING
  RETURNING id, slug, status
)
INSERT INTO public.audit_events (data_context, operation, actor, notes, detail)
SELECT 'vsac_packet:' || slug, 'created', 'seed-migration:20261203150000',
       'Seeded from reports/VSAC authoring packets.md (2026-12-03).',
       jsonb_build_object('packet_id', id, 'source', 'seed', 'status', status, 'version', 1)
  FROM ins;

-- 2. NSAIDs: 34 validated code(s), 4 open clinical question(s)
WITH ins AS (
  INSERT INTO public.vsac_authoring_packets
    (slug, source, status, priority, patient_impact, title, consumer, consumer_ref, purpose,
     code_system, code_system_version, definition_type, grouping_oids, codes, excluded_codes,
     unverified_codes, reuse_candidates, clinical_questions, entry_checklist, notes)
  VALUES (
    $t$nsaids$t$, 'seed', 'needs_clinical_decision', 'normal', 0,
    $t$NSAIDs$t$, $t$Safety Rule 2 - NSAID bleed risk, and the Drug-Allergy NSAID hypersensitivity dependency (Safety Alerts Engine)$t$,
    $cr${"dependency_names":["NSAIDs"],"dependency_ids":["935c6f74-90bc-48af-ba5d-7e29646a3853","4d99ba55-23f3-42ef-be2d-ce8d4fba927a"],"files":["src/lib/safety-alerts-engine.ts:L139","supabase/functions/_shared/safety-alerts-matching.ts:L80 (extensionalContains: exact string equality on the extensional code list)"],"verification":"an apixaban order plus an NSAID order should fire Safety Rule 2."}$cr$::jsonb,
    $pu${"clinical_focus":"Systemic non-steroidal anti-inflammatory drugs at ingredient level, for bleeding-risk decision support with concurrent anticoagulants.","data_element_scope":"Medication order or active medication; matched on the ordered RxNorm IN or PIN code.","inclusion_criteria":"RxNorm IN and PIN concepts for propionic acid derivatives, acetic acid derivatives, oxicams, fenamates, COX-2 selective inhibitors, nabumetone and diflunisal, in systemically administered forms.","exclusion_criteria":"Acetaminophen; triptans and ergots; topical-only salt forms; aspirin and other salicylates (pending decision 1 below); non-US-marketed salt forms."}$pu$::jsonb,
    $t$RxNorm$t$, $t$RxNorm 2026-11-02$t$, $t$extensional$t$, '{}',
    $co$[{"code":"5640","display":"ibuprofen","tty":"IN","validated":true},{"code":"1429044","display":"ibuprofen, sodium salt","tty":"PIN","validated":true},{"code":"36761","display":"ibuprofen lysine","tty":"PIN","validated":true},{"code":"7258","display":"naproxen","tty":"IN","validated":true},{"code":"142442","display":"naproxen sodium","tty":"PIN","validated":true},{"code":"35827","display":"ketorolac","tty":"IN","validated":true},{"code":"28200","display":"ketorolac tromethamine","tty":"PIN","validated":true},{"code":"3355","display":"diclofenac","tty":"IN","validated":true},{"code":"203214","display":"diclofenac sodium","tty":"PIN","validated":true},{"code":"81997","display":"diclofenac potassium","tty":"PIN","validated":true},{"code":"140587","display":"celecoxib","tty":"IN","validated":true},{"code":"41493","display":"meloxicam","tty":"IN","validated":true},{"code":"5781","display":"indomethacin","tty":"IN","validated":true},{"code":"1294612","display":"indomethacin sodium","tty":"PIN","validated":true},{"code":"258329","display":"indomethacin sodium trihydrate","tty":"PIN","validated":true},{"code":"6142","display":"ketoprofen","tty":"IN","validated":true},{"code":"28199","display":"ketoprofen lysine","tty":"PIN","validated":true},{"code":"24605","display":"etodolac","tty":"IN","validated":true},{"code":"31448","display":"nabumetone","tty":"IN","validated":true},{"code":"8356","display":"piroxicam","tty":"IN","validated":true},{"code":"10237","display":"sulindac","tty":"IN","validated":true},{"code":"32613","display":"oxaprozin","tty":"IN","validated":true},{"code":"660767","display":"oxaprozin potassium","tty":"PIN","validated":true},{"code":"4502","display":"flurbiprofen","tty":"IN","validated":true},{"code":"91351","display":"flurbiprofen sodium","tty":"PIN","validated":true},{"code":"3393","display":"diflunisal","tty":"IN","validated":true},{"code":"4331","display":"fenoprofen","tty":"IN","validated":true},{"code":"267171","display":"fenoprofen calcium","tty":"PIN","validated":true},{"code":"257844","display":"mefenamate","tty":"IN","validated":true},{"code":"6693","display":"mefenamic acid","tty":"PIN","validated":true},{"code":"10636","display":"tolmetin","tty":"IN","validated":true},{"code":"42935","display":"tolmetin sodium","tty":"PIN","validated":true},{"code":"588003","display":"meclofenamate","tty":"IN","validated":true},{"code":"6677","display":"meclofenamate sodium","tty":"PIN","validated":true}]$co$::jsonb,
    $ex$[{"code":"40968","display":"diclofenac epolamine","reason":"Topical patch; topical-only salt with minimal systemic exposure."},{"code":"236125","display":"diclofenac diethylammonium","reason":"Topical gel; topical-only salt with minimal systemic exposure."},{"code":"33787","display":"piroxicam cinnamate","reason":"Not US-marketed (an inference)."},{"code":"68115","display":"piroxicam-beta-cyclodextrin","reason":"Not US-marketed (an inference)."},{"code":"161","display":"acetaminophen","reason":"Not an NSAID. SPEHR orders it 22 times, so including it would fire false bleed alerts."},{"code":"37418","display":"sumatriptan","reason":"Not an NSAID (triptan)."},{"code":"3418","display":"dihydroergotamine","reason":"Not an NSAID (ergot)."},{"code":"1191","display":"aspirin","reason":"Held out pending clinical question q1."},{"code":"314293","display":"acetylsalicylate sodium","reason":"Held out pending clinical question q1."},{"code":"36108","display":"salsalate","reason":"Held out pending clinical question q4."}]$ex$::jsonb,
    $un$[]$un$::jsonb,
    $ru$[{"oid":"2.16.840.1.113762.1.4.1213.9","name":"NSAIDs","steward":"Meaningful Drug Interaction Alerts Steward","code_system":"RxNorm","expansion_size":184,"fit":"not_a_fit","note":"Rejected. SCD-level, so it would match none of SPEHR's ingredient-level orders."},{"oid":"2.16.840.1.113762.1.4.1200.168","name":"NSAID Ingrediant","steward":"Cliniwiz Steward","code_system":"RxNorm","expansion_size":22,"fit":"not_a_fit","note":"Rejected. 22 IN codes, but it contains acetaminophen 161, dihydroergotamine 3418 and sumatriptan 37418, none of which are NSAIDs. Acetaminophen is ordered 22 times in SPEHR, so importing it would fire false bleed alerts for apixaban plus acetaminophen."}]$ru$::jsonb,
    $cq$[{"id":"q1","question":"Aspirin. Including aspirin 1191 (and acetylsalicylate sodium 314293) makes Rule 2 fire on SPEHR's most common real combination, apixaban plus aspirin. Low-dose aspirin is chemically an NSAID and clinically a bleeding risk with a DOAC, but it is usually managed as an antiplatelet. Decide here, or under the Anticoagulants packet (question q1).","options":["Include aspirin 1191 and acetylsalicylate sodium 314293 in this set","Leave them out of this set"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q2","question":"One name, two consumers. A Drug-Allergy dependency row is also named 'NSAIDs' (purpose nsaid-hypersensitivity), and exact-name linking will bind both rows to this set. For NSAID hypersensitivity, aspirin cross-reactivity (aspirin-exacerbated respiratory disease) argues for including aspirin; for bleed risk you may want it out. If the answers differ, rename one dependency (for example to 'NSAID Hypersensitivity Allergens') so each binds to its own set.","options":["One set serves both consumers","Rename one dependency (for example 'NSAID Hypersensitivity Allergens') so each binds to its own set"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q3","question":"Route. At ingredient level, ophthalmic ketorolac is indistinguishable from IV ketorolac. Accept the false positives or add route logic to Rule 2?","options":["Accept the false positives","Add route logic to Rule 2 (a code change)"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q4","question":"Salsalate, a non-acetylated salicylate with little antiplatelet effect: include or not?","options":["Include salsalate 36108","Leave it out"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null}]$cq$::jsonb,
    $ec$["Open the VSAC Authoring Tool and sign in with your VSAC author account.","Reuse check first. Open each of these in VSAC and confirm it is still Active and maintained before deciding to import it instead of authoring: 2.16.840.1.113762.1.4.1213.9 \"NSAIDs\" (not a fit); 2.16.840.1.113762.1.4.1200.168 \"NSAID Ingrediant\" (not a fit).","Do not start authoring until the 4 open clinical question(s) in this packet are decided (q1, q2, q3, q4). The answers can change which codes belong in the set.","Create a new value set named exactly \"NSAIDs\".","Choose your steward organization. The steward who approves and publishes must be a different person from the author.","Enter the Clinical Focus purpose field exactly as written here: Systemic non-steroidal anti-inflammatory drugs at ingredient level, for bleeding-risk decision support with concurrent anticoagulants.","Enter the Data Element Scope purpose field exactly as written here: Medication order or active medication; matched on the ordered RxNorm IN or PIN code.","Enter the Inclusion Criteria purpose field exactly as written here: RxNorm IN and PIN concepts for propionic acid derivatives, acetic acid derivatives, oxicams, fenamates, COX-2 selective inhibitors, nabumetone and diflunisal, in systemically administered forms.","Enter the Exclusion Criteria purpose field exactly as written here: Acetaminophen; triptans and ergots; topical-only salt forms; aspirin and other salicylates (pending decision 1 below); non-US-marketed salt forms.","Set the code system to RxNorm (RxNorm 2026-11-02).","Set the definition type to Extensional: every code is added explicitly.","Add the 34 validated code(s) listed under Codes in this packet (19 IN, 15 PIN). Copy each code and display exactly as shown.","Do NOT add these deliberately excluded codes: 40968 diclofenac epolamine (Topical patch; topical-only salt with minimal systemic exposure); 236125 diclofenac diethylammonium (Topical gel; topical-only salt with minimal systemic exposure); 33787 piroxicam cinnamate (Not US-marketed (an inference)); 68115 piroxicam-beta-cyclodextrin (Not US-marketed (an inference)); 161 acetaminophen (Not an NSAID. SPEHR orders it 22 times, so including it would fire false bleed alerts); 37418 sumatriptan (Not an NSAID (triptan)); 3418 dihydroergotamine (Not an NSAID (ergot)); 1191 aspirin (Held out pending clinical question q1); 314293 acetylsalicylate sodium (Held out pending clinical question q1); 36108 salsalate (Held out pending clinical question q4).","Let VSAC validate the code list. VSAC re-validates every code against the current code system release; anything it flags overrides this packet, so correct the packet and tell the steward.","Save the value set and submit it to your steward for review and publication.","When VSAC assigns the OID and the steward publishes, record the OID, version, steward and author on this packet in SPEHR. SPEHR refuses to mark it published if the author and the steward are the same person.","In SPEHR's Value Set Library, import the value set by OID. Confirm the imported name matches \"NSAIDs\" exactly; SPEHR links dependencies by exact name, so if it differs bind it by hand.","Promote the imported draft to published after clinical review, then bind it to the waiting consumer(s): NSAIDs.","Prove it works with a seeded test patient: an apixaban order plus an NSAID order should fire Safety Rule 2."]$ec$::jsonb,
    $t$Seeded from reports/VSAC authoring packets.md (2026-12-03). Both reuse candidates were rejected; author the set below. Ingredient-level (IN plus PIN) for the same reason as the Anticoagulants packet. Two corrections caught during validation: RxCUI 6835, which looks like mefenamic acid, is actually methimazole; mefenamic acid's ingredient code is 257844 'mefenamate' and 6693 'mefenamic acid' is the PIN. Two dependency rows are named 'NSAIDs' (rule2-anticoag-bleed and nsaid-hypersensitivity); see clinical question q2. patient_impact is left at 0: the packet gives order counts only. VSAC-side facts (OIDs, stewards, expansion sizes) come from public mirrors of VSAC content (mostly 2017-2022 snapshots) and the eCQI Resource Center; open every reuse OID in VSAC and confirm it is still Active and maintained before importing it.$t$
  )
  ON CONFLICT (slug) DO NOTHING
  RETURNING id, slug, status
)
INSERT INTO public.audit_events (data_context, operation, actor, notes, detail)
SELECT 'vsac_packet:' || slug, 'created', 'seed-migration:20261203150000',
       'Seeded from reports/VSAC authoring packets.md (2026-12-03).',
       jsonb_build_object('packet_id', id, 'source', 'seed', 'status', status, 'version', 1)
  FROM ins;

-- 3. Penicillin Class Drugs: 39 validated code(s), 3 open clinical question(s)
WITH ins AS (
  INSERT INTO public.vsac_authoring_packets
    (slug, source, status, priority, patient_impact, title, consumer, consumer_ref, purpose,
     code_system, code_system_version, definition_type, grouping_oids, codes, excluded_codes,
     unverified_codes, reuse_candidates, clinical_questions, entry_checklist, notes)
  VALUES (
    $t$penicillin-class-drugs$t$, 'seed', 'needs_clinical_decision', 'normal', 0,
    $t$Penicillin Class Drugs$t$, $t$Drug-Allergy dependency 'Penicillin Class Drugs' (purpose penicillin); Safety Rule 1 also scans every published set whose name shares a token with the allergy substance$t$,
    $cr${"dependency_names":["Penicillin Class Drugs"],"dependency_ids":["38c9e846-aeb3-485d-ae38-72f664a6afae"],"files":["src/lib/safety-alerts-engine.ts:L406-L426","supabase/functions/_shared/safety-alerts-matching.ts:L80 (extensionalContains: exact string equality on the extensional code list)"]}$cr$::jsonb,
    $pu${"clinical_focus":"Penicillin-class antibiotics at ingredient level (including beta-lactamase-inhibitor combinations), for drug-allergy decision support in patients with a documented penicillin allergy.","data_element_scope":"Medication order; matched on the ordered RxNorm IN, PIN, MIN or SCD code.","inclusion_criteria":"RxNorm IN and PIN concepts for natural, aminopenicillin, antistaphylococcal, carboxy- and ureido-penicillins; US-marketed MIN combinations with clavulanate, sulbactam or tazobactam; and any SCD that SPEHR's order catalog writes directly.","exclusion_criteria":"Cephalosporins, carbapenems and monobactams (separate sets); non-US multi-ingredient combinations (for example with ambroxol or bromhexine)."}$pu$::jsonb,
    $t$RxNorm$t$, $t$RxNorm 2026-11-02$t$, $t$extensional$t$, '{}',
    $co$[{"code":"723","display":"amoxicillin","tty":"IN","validated":true},{"code":"733","display":"ampicillin","tty":"IN","validated":true},{"code":"7980","display":"penicillin G","tty":"IN","validated":true},{"code":"7984","display":"penicillin V","tty":"IN","validated":true},{"code":"8339","display":"piperacillin","tty":"IN","validated":true},{"code":"7233","display":"nafcillin","tty":"IN","validated":true},{"code":"7773","display":"oxacillin","tty":"IN","validated":true},{"code":"3356","display":"dicloxacillin","tty":"IN","validated":true},{"code":"10591","display":"ticarcillin","tty":"IN","note":"Discontinued agent. See clinical question q2.","validated":true},{"code":"2015","display":"carbenicillin","tty":"IN","note":"Discontinued agent. See clinical question q2.","validated":true},{"code":"1297882","display":"amoxicillin anhydrous","tty":"PIN","validated":true},{"code":"133008","display":"amoxicillin trihydrate","tty":"PIN","validated":true},{"code":"267360","display":"amoxicillin sodium","tty":"PIN","validated":true},{"code":"203115","display":"ampicillin trihydrate","tty":"PIN","validated":true},{"code":"221058","display":"ampicillin (anhydrous)","tty":"PIN","validated":true},{"code":"81953","display":"ampicillin sodium","tty":"PIN","validated":true},{"code":"1299048","display":"hetacillin potassium","tty":"PIN","note":"Discontinued agent. See clinical question q2.","validated":true},{"code":"203133","display":"penicillin G potassium","tty":"PIN","validated":true},{"code":"7982","display":"penicillin G benzathine","tty":"PIN","validated":true},{"code":"7983","display":"penicillin G procaine","tty":"PIN","validated":true},{"code":"9900","display":"penicillin G sodium","tty":"PIN","validated":true},{"code":"18926","display":"penicillin V benzathine","tty":"PIN","validated":true},{"code":"203195","display":"penicillin V potassium","tty":"PIN","validated":true},{"code":"236517","display":"penicillin V calcium","tty":"PIN","validated":true},{"code":"1546000","display":"piperacillin anhydrous","tty":"PIN","validated":true},{"code":"203134","display":"piperacillin sodium","tty":"PIN","validated":true},{"code":"9893","display":"nafcillin sodium","tty":"PIN","validated":true},{"code":"485026","display":"nafcillin sodium monohydrate","tty":"PIN","validated":true},{"code":"9898","display":"oxacillin sodium","tty":"PIN","validated":true},{"code":"267257","display":"dicloxacillin sodium","tty":"PIN","validated":true},{"code":"142447","display":"ticarcillin disodium","tty":"PIN","note":"Discontinued agent. See clinical question q2.","validated":true},{"code":"258332","display":"carbenicillin disodium","tty":"PIN","note":"Discontinued agent. See clinical question q2.","validated":true},{"code":"56461","display":"carbenicillin indanyl sodium","tty":"PIN","note":"Discontinued agent. See clinical question q2.","validated":true},{"code":"42580","display":"carbenicillin phenyl sodium","tty":"PIN","note":"Discontinued agent. See clinical question q2.","validated":true},{"code":"19711","display":"amoxicillin / clavulanate","tty":"MIN","validated":true},{"code":"1009148","display":"ampicillin / sulbactam","tty":"MIN","validated":true},{"code":"74169","display":"piperacillin / tazobactam","tty":"MIN","validated":true},{"code":"113931","display":"clavulanate / ticarcillin","tty":"MIN","note":"Discontinued agent. See clinical question q2.","validated":true},{"code":"562508","display":"amoxicillin 875 MG / clavulanate 125 MG Oral Tablet","tty":"SCD","note":"SPEHR's order catalog writes this SCD code directly. See clinical question q3.","validated":true}]$co$::jsonb,
    $ex$[]$ex$::jsonb,
    $un$[]$un$::jsonb,
    $ru$[{"oid":"2.16.840.1.113762.1.4.1078.731","name":"Penicillin Allergy RXNORM","code_system":"RxNorm","expansion_size":177,"fit":"partial","note":"Already imported and published in SPEHR on 2026-11-23. Contains amoxicillin 723 and SPEHR's amoxicillin/clavulanate SCD 562508, and no cephalosporins. But SPEHR's stored expansion has no ampicillin 733, penicillin G 7980, penicillin V 7984, piperacillin 8339 or piperacillin/tazobactam 74169, so a penicillin-allergic patient ordered pip/tazo or ampicillin is not caught. CHECK IN VSAC FIRST: if the current VSAC expansion now includes ampicillin, penicillin G/V and piperacillin, a re-sync plus a manual binding of the 'Penicillin Class Drugs' dependency to this set may be enough; otherwise author the set below."},{"oid":"2.16.840.1.113762.1.4.1196.1370","name":"Beta lactam ingredients for allergy determination RXNORM","code_system":"RxNorm","expansion_size":222,"fit":"not_a_fit","note":"Also published in SPEHR. Contains the missing ingredients, but also cephalosporins (for example ceftriaxone 2193). Its name shares no token with an allergy substance written as 'Penicillin', so Rule 1's name match does not use it for penicillin allergies."}]$ru$::jsonb,
    $cq$[{"id":"q1","question":"Cephalosporin cross-reactivity. Keep cephalosporins out of this set (current allergy practice does not treat all cephalosporins as contraindicated), and decide separately whether a 'Cephalosporin Drugs' set, which already has its own dependency row, should include only side-chain-similar first-generation agents such as cephalexin and cefadroxil. SPEHR currently codes cephalosporin allergies as SNOMED 764146007 'Penicillin' (allergen-map.ts:L21-L78), so a cefazolin-allergic patient is treated as penicillin-allergic regardless of any value set; fix that mapping first.","options":["Keep cephalosporins out of this set","Also define a separate 'Cephalosporin Drugs' set limited to side-chain-similar first-generation agents (cephalexin, cefadroxil)"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q2","question":"Discontinued agents (ticarcillin, carbenicillin, hetacillin): keep for historical orders or drop?","options":["Keep for historical orders","Drop them"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q3","question":"SCDs. The single SCD (amoxicillin 875 MG / clavulanate 125 MG Oral Tablet 562508) is a workaround for SPEHR's order catalog. If the catalog changes, this list drifts unless ingredient normalization is added to the matcher. Keep the SCD workaround?","options":["Keep the SCD","Drop it and add ingredient normalization to the matcher (a code change)"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null}]$cq$::jsonb,
    $ec$["Open the VSAC Authoring Tool and sign in with your VSAC author account.","Reuse check first. Open each of these in VSAC and confirm it is still Active and maintained before deciding to import it instead of authoring: 2.16.840.1.113762.1.4.1078.731 \"Penicillin Allergy RXNORM\" (partial); 2.16.840.1.113762.1.4.1196.1370 \"Beta lactam ingredients for allergy determination RXNORM\" (not a fit).","Do not start authoring until the 3 open clinical question(s) in this packet are decided (q1, q2, q3). The answers can change which codes belong in the set.","Create a new value set named exactly \"Penicillin Class Drugs\".","Choose your steward organization. The steward who approves and publishes must be a different person from the author.","Enter the Clinical Focus purpose field exactly as written here: Penicillin-class antibiotics at ingredient level (including beta-lactamase-inhibitor combinations), for drug-allergy decision support in patients with a documented penicillin allergy.","Enter the Data Element Scope purpose field exactly as written here: Medication order; matched on the ordered RxNorm IN, PIN, MIN or SCD code.","Enter the Inclusion Criteria purpose field exactly as written here: RxNorm IN and PIN concepts for natural, aminopenicillin, antistaphylococcal, carboxy- and ureido-penicillins; US-marketed MIN combinations with clavulanate, sulbactam or tazobactam; and any SCD that SPEHR's order catalog writes directly.","Enter the Exclusion Criteria purpose field exactly as written here: Cephalosporins, carbapenems and monobactams (separate sets); non-US multi-ingredient combinations (for example with ambroxol or bromhexine).","Set the code system to RxNorm (RxNorm 2026-11-02).","Set the definition type to Extensional: every code is added explicitly.","Add the 39 validated code(s) listed under Codes in this packet (10 IN, 24 PIN, 4 MIN, 1 SCD). Copy each code and display exactly as shown.","Let VSAC validate the code list. VSAC re-validates every code against the current code system release; anything it flags overrides this packet, so correct the packet and tell the steward.","Save the value set and submit it to your steward for review and publication.","When VSAC assigns the OID and the steward publishes, record the OID, version, steward and author on this packet in SPEHR. SPEHR refuses to mark it published if the author and the steward are the same person.","In SPEHR's Value Set Library, import the value set by OID. Confirm the imported name matches \"Penicillin Class Drugs\" exactly; SPEHR links dependencies by exact name, so if it differs bind it by hand.","Promote the imported draft to published after clinical review, then bind it to the waiting consumer(s): Penicillin Class Drugs."]$ec$::jsonb,
    $t$Seeded from reports/VSAC authoring packets.md (2026-12-03). Author the set below unless the CHECK IN VSAC FIRST step on the Penicillin Allergy RXNORM reuse candidate shows the existing set is now complete. 39 codes: 10 IN + 24 PIN + 4 MIN + 1 SCD, all RxNav Active. The packet gives no patient figures, so patient_impact is 0. VSAC-side facts (OIDs, stewards, expansion sizes) come from public mirrors of VSAC content (mostly 2017-2022 snapshots) and the eCQI Resource Center; open every reuse OID in VSAC and confirm it is still Active and maintained before importing it.$t$
  )
  ON CONFLICT (slug) DO NOTHING
  RETURNING id, slug, status
)
INSERT INTO public.audit_events (data_context, operation, actor, notes, detail)
SELECT 'vsac_packet:' || slug, 'created', 'seed-migration:20261203150000',
       'Seeded from reports/VSAC authoring packets.md (2026-12-03).',
       jsonb_build_object('packet_id', id, 'source', 'seed', 'status', status, 'version', 1)
  FROM ins;

-- 4. Sepsis Indicators: 6 validated code(s), 3 open clinical question(s)
WITH ins AS (
  INSERT INTO public.vsac_authoring_packets
    (slug, source, status, priority, patient_impact, title, consumer, consumer_ref, purpose,
     code_system, code_system_version, definition_type, grouping_oids, codes, excluded_codes,
     unverified_codes, reuse_candidates, clinical_questions, entry_checklist, notes)
  VALUES (
    $t$sepsis-indicators$t$, 'seed', 'needs_clinical_decision', 'normal', 0,
    $t$Sepsis Indicators$t$, $t$Safety Rule 4 - sepsis (Safety Alerts Engine) and the CDS 'Sepsis Bundle' order set$t$,
    $cr${"dependency_names":["Sepsis Indicators"],"dependency_ids":["a438f2bf-3662-49ea-b34a-aa9e89f9ca7f"],"files":["src/lib/safety-alerts-engine.ts:L654-L670","src/lib/cds-order-sets.ts:L144","supabase/functions/_shared/safety-alerts-matching.ts:L80 (extensionalContains: exact string equality on the extensional code list)"],"verification":"an approved NLP note containing SNOMED 91302008 should fire Safety Rule 4 (rules 3 and 4 read only approved nlp_audit_logs rows)."}$cr$::jsonb,
    $pu${"clinical_focus":"Documented sepsis, severe sepsis and septic shock diagnoses that should prompt the hour-3 sepsis bundle.","data_element_scope":"Diagnosis or problem concept extracted from clinical narrative (approved NLP output) or documented as a condition.","inclusion_criteria":"Sepsis and all its subtypes, including organism-specific sepsis and sepsis with acute organ dysfunction; septic shock and its subtypes.","exclusion_criteria":"Isolated signs and symptoms (fever, chills, raised temperature, tachycardia); localized infections without systemic involvement; bacteremia without sepsis."}$pu$::jsonb,
    $t$SNOMED CT$t$, $t$SNOMED CT International 20260701$t$, $t$extensional$t$, '{}',
    $co$[{"code":"91302008","display":"Sepsis","validated":true},{"code":"76571007","display":"Septic shock","validated":true},{"code":"10001005","display":"Bacterial sepsis","validated":true},{"code":"447931005","display":"Clinical sepsis","validated":true},{"code":"238150007","display":"Sepsis syndrome","validated":true},{"code":"449082003","display":"Sepsis caused by Gram negative bacteria","validated":true}]$co$::jsonb,
    $ex$[{"code":"386661006","display":"Fever","reason":"Isolated sign. Present on 91 SPEHR patients; including it would fire a CRITICAL sepsis alert on routine fever."},{"code":"43724002","display":"Chill","reason":"Isolated sign. Present on 10 SPEHR patients; including it would fire a CRITICAL sepsis alert."},{"code":"50177009","display":"Temperature elevated","reason":"Isolated sign. Present on 10 SPEHR patients; including it would fire a CRITICAL sepsis alert."},{"code":"5758002","display":"Bacteremia","reason":"SNOMED names this Bacteremia; bacteremia without sepsis is excluded. cds-order-sets.ts (L101-L112) triggers it as 'Infection', a wrong label that should be corrected."}]$ex$::jsonb,
    $un$[{"code":"238149007","display":"Systemic inflammatory response syndrome","note":"Include only if clinical question q1 is decided yes. Named in the packet's intensional definition but not individually validated there; check in VSAC."}]$un$::jsonb,
    $ru$[{"oid":"2.16.840.1.113762.1.4.1200.137","name":"Sepsis","steward":"Cliniwiz Steward","code_system":"SNOMED CT","expansion_size":53,"fit":"partial","note":"SNOMED, mirror version 20201122. Includes Sepsis 91302008, but also obstetric, neonatal and 'chronic bronchial sepsis' concepts. Lacks Septic shock 76571007 and SIRS."},{"oid":"2.16.840.1.113883.17.4077.3.2046","name":"Septic Shock","steward":"ACEP/AMA-PCPI","code_system":"SNOMED CT / ICD-10-CM / UMLS (mixed)","expansion_size":37,"fit":"partial","note":"Grouping of 37 mixed SNOMED/ICD-10-CM/UMLS codes; septic shock only."},{"oid":"2.16.840.1.113883.17.4077.3.2035","name":"Severe Sepsis","steward":"ACEP/AMA-PCPI","code_system":"SNOMED CT","expansion_size":6,"fit":"not_a_fit","note":"Grouping of 6 organism-specific SNOMED codes; too narrow."},{"oid":"2.16.840.1.113883.3.666.5.1129","name":"Sepsis (Diagnosis)","fit":"check_in_vsac","note":"Already referenced in SPEHR's medical_terminology table (stored as if it were a code). Its contents could not be retrieved. Check it in VSAC: it may be the best reuse option."}]$ru$::jsonb,
    $cq$[{"id":"q1","question":"SIRS (238149007). SIRS can be non-infectious. Include it or not?","options":["Include SIRS 238149007","Leave it out"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q2","question":"Obstetric and neonatal sepsis subtypes in an adult ED/inpatient demo: keep them (they come with the intensional definition) or exclude them?","options":["Keep them","Exclude them"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q3","question":"Septic shock overlap. The CDS module already handles 76571007 with a separate 'Septic Shock' order set that supersedes the Sepsis Bundle, so including it here is safe for CDS. Safety Rule 4 would also fire on it, which is likely desired. Keep septic shock 76571007 in this set?","options":["Keep 76571007 in this set","Exclude it"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null}]$cq$::jsonb,
    $ec$["Open the VSAC Authoring Tool and sign in with your VSAC author account.","Reuse check first. Open each of these in VSAC and confirm it is still Active and maintained before deciding to import it instead of authoring: 2.16.840.1.113762.1.4.1200.137 \"Sepsis\" (partial); 2.16.840.1.113883.17.4077.3.2046 \"Septic Shock\" (partial); 2.16.840.1.113883.17.4077.3.2035 \"Severe Sepsis\" (not a fit); 2.16.840.1.113883.3.666.5.1129 \"Sepsis (Diagnosis)\" (check in VSAC).","Do not start authoring until the 3 open clinical question(s) in this packet are decided (q1, q2, q3). The answers can change which codes belong in the set.","Create a new value set named exactly \"Sepsis Indicators\".","Choose your steward organization. The steward who approves and publishes must be a different person from the author.","Enter the Clinical Focus purpose field exactly as written here: Documented sepsis, severe sepsis and septic shock diagnoses that should prompt the hour-3 sepsis bundle.","Enter the Data Element Scope purpose field exactly as written here: Diagnosis or problem concept extracted from clinical narrative (approved NLP output) or documented as a condition.","Enter the Inclusion Criteria purpose field exactly as written here: Sepsis and all its subtypes, including organism-specific sepsis and sepsis with acute organ dysfunction; septic shock and its subtypes.","Enter the Exclusion Criteria purpose field exactly as written here: Isolated signs and symptoms (fever, chills, raised temperature, tachycardia); localized infections without systemic involvement; bacteremia without sepsis.","Set the code system to SNOMED CT (SNOMED CT International 20260701).","Set the definition type to Extensional: every code is added explicitly.","Add the 6 validated code(s) listed under Codes in this packet. Copy each code and display exactly as shown.","Do NOT add these deliberately excluded codes: 386661006 Fever (Isolated sign. Present on 91 SPEHR patients; including it would fire a CRITICAL sepsis alert on routine fever); 43724002 Chill (Isolated sign. Present on 10 SPEHR patients; including it would fire a CRITICAL sepsis alert); 50177009 Temperature elevated (Isolated sign. Present on 10 SPEHR patients; including it would fire a CRITICAL sepsis alert); 5758002 Bacteremia (SNOMED names this Bacteremia; bacteremia without sepsis is excluded. cds-order-sets.ts (L101-L112) triggers it as 'Infection', a wrong label that should be corrected).","Check the 1 unverified code(s) in VSAC. Add one only if VSAC shows it Active and no open clinical question rules it out: 238149007 Systemic inflammatory response syndrome.","Let VSAC validate the code list. VSAC re-validates every code against the current code system release; anything it flags overrides this packet, so correct the packet and tell the steward.","Save the value set and submit it to your steward for review and publication.","When VSAC assigns the OID and the steward publishes, record the OID, version, steward and author on this packet in SPEHR. SPEHR refuses to mark it published if the author and the steward are the same person.","In SPEHR's Value Set Library, import the value set by OID. Confirm the imported name matches \"Sepsis Indicators\" exactly; SPEHR links dependencies by exact name, so if it differs bind it by hand.","Promote the imported draft to published after clinical review, then bind it to the waiting consumer(s): Sepsis Indicators.","Prove it works with a seeded test patient: an approved NLP note containing SNOMED 91302008 should fire Safety Rule 4 (rules 3 and 4 read only approved nlp_audit_logs rows)."]$ec$::jsonb,
    $t$Seeded from reports/VSAC authoring packets.md (2026-12-03). Definition type: the packet RECOMMENDS an intensional definition (descendant-or-self of 91302008 |Sepsis|, plus 238149007 if q1 says yes), because SPEHR matches exact codes and an extensional list would silently miss unenumerated sepsis subtypes. It is seeded as extensional because only the 6-code core is validated here (the packet's stated extensional fallback); change the definition type once the recommendation is accepted and VSAC's expansion has been reviewed. BLOCKERS NO VALUE SET FIXES: (1) rules 3 and 4 fire only on nlp_audit_logs rows with status = 'approved' and there are 0 such rows; (2) the CDS watcher reads only top-level 'SNOMED CT'/snomed arrays in standardized_output, while live rows store codes under stream_a/stream_b. patient_impact is 0: no approved NLP rows exist. VSAC-side facts (OIDs, stewards, expansion sizes) come from public mirrors of VSAC content (mostly 2017-2022 snapshots) and the eCQI Resource Center; open every reuse OID in VSAC and confirm it is still Active and maintained before importing it.$t$
  )
  ON CONFLICT (slug) DO NOTHING
  RETURNING id, slug, status
)
INSERT INTO public.audit_events (data_context, operation, actor, notes, detail)
SELECT 'vsac_packet:' || slug, 'created', 'seed-migration:20261203150000',
       'Seeded from reports/VSAC authoring packets.md (2026-12-03).',
       jsonb_build_object('packet_id', id, 'source', 'seed', 'status', status, 'version', 1)
  FROM ins;

-- 5. High-Acuity ED Presentations: 17 validated code(s), 4 open clinical question(s)
WITH ins AS (
  INSERT INTO public.vsac_authoring_packets
    (slug, source, status, priority, patient_impact, title, consumer, consumer_ref, purpose,
     code_system, code_system_version, definition_type, grouping_oids, codes, excluded_codes,
     unverified_codes, reuse_candidates, clinical_questions, entry_checklist, notes)
  VALUES (
    $t$high-acuity-ed-presentations$t$, 'seed', 'needs_clinical_decision', 'normal', 104,
    $t$High-Acuity ED Presentations$t$, $t$Safety Rule 3 - high-acuity ED cohort, the CDS suggestions watcher, and the cohort strip$t$,
    $cr${"dependency_names":["High-Acuity ED Presentations"],"dependency_ids":["27809592-f45a-4084-8e7c-e642b6f59a66"],"files":["src/lib/safety-alerts-engine.ts:L620-L651","src/hooks/useCdsSuggestionsWatcher.ts:L97","src/hooks/useCohortCounts.ts:L18-L83","supabase/functions/_shared/safety-alerts-matching.ts:L80 (extensionalContains: exact string equality on the extensional code list)"],"verification":"an active condition from the High-Acuity list should appear in the cohort strip (it looks up custom_value_sets.name = 'High-Acuity ED Presentations' directly)."}$cr$::jsonb,
    $pu${"clinical_focus":"Immediately life-threatening emergency presentations that warrant immediate physician review (ESI level 1–2–type conditions).","data_element_scope":"Diagnosis, problem or presenting condition, from approved NLP output or an active condition.","inclusion_criteria":"Cardiac arrest; acute coronary syndromes; acute stroke and intracranial hemorrhage; shock states including septic shock; anaphylaxis; acute respiratory failure and acute pulmonary edema; status epilepticus and coma; pulmonary embolism; aortic dissection; gastrointestinal hemorrhage; diabetic ketoacidosis.","exclusion_criteria":"Chronic or historical forms of the same conditions; nonspecific symptoms (chest pain, dyspnea, abdominal pain); isolated vital-sign findings."}$pu$::jsonb,
    $t$SNOMED CT$t$, $t$SNOMED CT International 20260701$t$, $t$extensional$t$, '{}',
    $co$[{"code":"410429000","display":"Cardiac arrest","validated":true},{"code":"57054005","display":"Acute myocardial infarction","validated":true},{"code":"394659003","display":"Acute coronary syndrome","validated":true},{"code":"230690007","display":"Cerebrovascular accident","note":"May be a chronic problem-list entry. See clinical question q1.","validated":true},{"code":"422504002","display":"Ischemic stroke","note":"SPEHR has 104 patients with this as an ACTIVE condition, which looks like history rather than an acute presentation. See clinical question q1.","validated":true},{"code":"274100004","display":"Cerebral hemorrhage","validated":true},{"code":"27942005","display":"Shock","validated":true},{"code":"76571007","display":"Septic shock","validated":true},{"code":"39579001","display":"Anaphylaxis","validated":true},{"code":"65710008","display":"Acute respiratory failure","validated":true},{"code":"19242006","display":"Pulmonary edema","validated":true},{"code":"230456007","display":"Status epilepticus","validated":true},{"code":"371632003","display":"Coma","validated":true},{"code":"59282003","display":"Pulmonary embolism","validated":true},{"code":"308546005","display":"Dissection of aorta","validated":true},{"code":"74474003","display":"Gastrointestinal hemorrhage","validated":true},{"code":"420422005","display":"Diabetic ketoacidosis","validated":true}]$co$::jsonb,
    $ex$[]$ex$::jsonb,
    $un$[{"code":"289195008","display":"Slurred speech","note":"Validated (result=true, SNOMED CT International 20260701) but HELD OUT pending clinical question q2. 10 SPEHR patients. Do not add to codes until decided."},{"code":"95666008","display":"Weakness of face muscles","note":"Validated (result=true) but HELD OUT pending clinical question q2. 10 SPEHR patients. Do not add to codes until decided."},{"code":"278286009","display":"Right hemiparesis","note":"Validated (result=true) but HELD OUT pending clinical question q2. 4 SPEHR patients. Do not add to codes until decided."},{"code":"286933003","display":"Confusional state","note":"Validated (result=true) but HELD OUT pending clinical question q2. 10 SPEHR patients. Do not add to codes until decided."}]$un$::jsonb,
    $ru$[{"oid":"2.16.840.1.113883.3.117.1.7.1.247","name":"Ischemic Stroke","steward":"TJC","code_system":"SNOMED CT (grouping)","expansion_size":200,"fit":"partial","note":"Published grouping, 200 codes including 109 SNOMED. Could be a component of this set, but see clinical question q1. No VSAC set expresses 'high-acuity ED presentation'; it is a local operational concept."}]$ru$::jsonb,
    $cq$[{"id":"q1","question":"Ischemic stroke and CVA as chronic problem-list entries. SPEHR has 104 patients with an active conditions row of 422504002 'Ischemic stroke', which looks like history rather than an acute presentation. With these codes in the set, the cohort strip would count all 104 as high-acuity. Either drop 422504002/230690007 and rely on the acute signs, or fix SPEHR so historical strokes are not stored as active conditions.","options":["Drop 422504002 and 230690007 and rely on the acute signs","Keep them and fix SPEHR so historical strokes are not stored as active conditions"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q2","question":"Symptoms vs diagnoses. Should acute stroke signs (slurred speech 289195008, facial weakness 95666008, hemiparesis 278286009) or acute confusion (286933003) count? They are what the NLP pipeline actually extracts. They are currently held out of the code list.","options":["Include the stroke signs","Include acute confusion","Keep all of them out"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q3","question":"Descendants. An extensional list matches only these exact codes; for example 'Acute ST segment elevation myocardial infarction' would not match 57054005. Choose intensional descendant-or-self per code (larger expansion, more complete) or keep the short list?","options":["Intensional, descendant-or-self on each code","Keep the short extensional list"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null},{"id":"q4","question":"ACS overlap. The CDS module also expects an 'Acute Coronary Syndrome Presentations' set, which does not exist in SPEHR either, so the ACS order set is dormant too. Do ACS codes live here, there, or both?","options":["Here","In a separate 'Acute Coronary Syndrome Presentations' set","Both"],"decision":null,"rationale":null,"decided_by":null,"decided_at":null}]$cq$::jsonb,
    $ec$["Open the VSAC Authoring Tool and sign in with your VSAC author account.","Reuse check first. Open each of these in VSAC and confirm it is still Active and maintained before deciding to import it instead of authoring: 2.16.840.1.113883.3.117.1.7.1.247 \"Ischemic Stroke\" (partial).","Do not start authoring until the 4 open clinical question(s) in this packet are decided (q1, q2, q3, q4). The answers can change which codes belong in the set.","Create a new value set named exactly \"High-Acuity ED Presentations\".","Choose your steward organization. The steward who approves and publishes must be a different person from the author.","Enter the Clinical Focus purpose field exactly as written here: Immediately life-threatening emergency presentations that warrant immediate physician review (ESI level 1–2–type conditions).","Enter the Data Element Scope purpose field exactly as written here: Diagnosis, problem or presenting condition, from approved NLP output or an active condition.","Enter the Inclusion Criteria purpose field exactly as written here: Cardiac arrest; acute coronary syndromes; acute stroke and intracranial hemorrhage; shock states including septic shock; anaphylaxis; acute respiratory failure and acute pulmonary edema; status epilepticus and coma; pulmonary embolism; aortic dissection; gastrointestinal hemorrhage; diabetic ketoacidosis.","Enter the Exclusion Criteria purpose field exactly as written here: Chronic or historical forms of the same conditions; nonspecific symptoms (chest pain, dyspnea, abdominal pain); isolated vital-sign findings.","Set the code system to SNOMED CT (SNOMED CT International 20260701).","Set the definition type to Extensional: every code is added explicitly.","Add the 17 validated code(s) listed under Codes in this packet. Copy each code and display exactly as shown.","Check the 4 unverified code(s) in VSAC. Add one only if VSAC shows it Active and no open clinical question rules it out: 289195008 Slurred speech; 95666008 Weakness of face muscles; 278286009 Right hemiparesis; 286933003 Confusional state.","Let VSAC validate the code list. VSAC re-validates every code against the current code system release; anything it flags overrides this packet, so correct the packet and tell the steward.","Save the value set and submit it to your steward for review and publication.","When VSAC assigns the OID and the steward publishes, record the OID, version, steward and author on this packet in SPEHR. SPEHR refuses to mark it published if the author and the steward are the same person.","In SPEHR's Value Set Library, import the value set by OID. Confirm the imported name matches \"High-Acuity ED Presentations\" exactly; SPEHR links dependencies by exact name, so if it differs bind it by hand.","Promote the imported draft to published after clinical review, then bind it to the waiting consumer(s): High-Acuity ED Presentations.","Prove it works with a seeded test patient: an active condition from the High-Acuity list should appear in the cohort strip (it looks up custom_value_sets.name = 'High-Acuity ED Presentations' directly)."]$ec$::jsonb,
    $t$Seeded from reports/VSAC authoring packets.md (2026-12-03). No VSAC equivalent exists; author a new set. 17 codes validated. patient_impact 104 is the packet's count of patients with an active 422504002 'Ischemic stroke' condition, who would all be counted as high-acuity by the cohort strip if that code stays in (clinical question q1); the figure depends on that decision. Definition type is seeded as extensional; the packet allows intensional descendant-or-self (clinical question q3). The packet also lists a blocker no value set fixes: rule 3 fires only on approved nlp_audit_logs rows, and there are 0. VSAC-side facts (OIDs, stewards, expansion sizes) come from public mirrors of VSAC content (mostly 2017-2022 snapshots) and the eCQI Resource Center; open every reuse OID in VSAC and confirm it is still Active and maintained before importing it.$t$
  )
  ON CONFLICT (slug) DO NOTHING
  RETURNING id, slug, status
)
INSERT INTO public.audit_events (data_context, operation, actor, notes, detail)
SELECT 'vsac_packet:' || slug, 'created', 'seed-migration:20261203150000',
       'Seeded from reports/VSAC authoring packets.md (2026-12-03).',
       jsonb_build_object('packet_id', id, 'source', 'seed', 'status', status, 'version', 1)
  FROM ins;


COMMIT;
