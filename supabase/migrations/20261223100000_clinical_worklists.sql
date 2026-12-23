-- Clinical worklists: critical-result acknowledgement, attributable tasks and discharge checks, repeat doses.
--
--   1. critical_result_acks: append-only record of who read a critical result back, when, and what they did. An undo is
--      a second row ('retract'), accepted from the same person within a minute. Nothing is edited or deleted.
--   2. clinical_task_events: append-only done / undone record behind the nursing task list and the discharge checklist.
--   3. open_critical_results(): critical laboratory results and critical imaging impressions with no standing
--      acknowledgement. The worklist, the board badges and the discharge checklist all read this one function.
--   4. mar_logs gains the order and the due time of a repeat dose. The first dose stays on medication_orders and is
--      checked by medication_safety_gate(); mar_dose_gate() applies the same safety rules to every later dose.
-- No existing function is replaced and no past row is changed. Safe to run more than once.

-- 1. Acknowledgements -------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.critical_result_acks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action text NOT NULL DEFAULT 'acknowledge' CHECK (action IN ('acknowledge', 'retract')),
  retracts_id uuid REFERENCES public.critical_result_acks (id) ON DELETE CASCADE,
  result_kind text NOT NULL CHECK (result_kind IN ('lab', 'imaging')),
  result_id uuid NOT NULL,
  mrn text NOT NULL,
  facility_name text,
  result_summary text NOT NULL,
  resulted_at timestamptz,
  acknowledged_by text NOT NULL CHECK (btrim(acknowledged_by) <> ''),
  acknowledged_role text,
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  read_back_text text,
  action_taken text,
  created_by_type public.provenance_origin NOT NULL DEFAULT 'human',
  CONSTRAINT critical_result_acks_complete CHECK (
    (action = 'acknowledge' AND retracts_id IS NULL
      AND btrim(COALESCE(read_back_text, '')) <> '' AND btrim(COALESCE(action_taken, '')) <> '')
    OR (action = 'retract' AND retracts_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS critical_result_acks_result_idx ON public.critical_result_acks (result_kind, result_id);
CREATE INDEX IF NOT EXISTS critical_result_acks_mrn_idx ON public.critical_result_acks (mrn);
CREATE UNIQUE INDEX IF NOT EXISTS critical_result_acks_retract_once
  ON public.critical_result_acks (retracts_id) WHERE retracts_id IS NOT NULL;

-- The server, not the browser, says when it happened and which patient and result it was.
CREATE OR REPLACE FUNCTION public.critical_result_ack_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  orig critical_result_acks;
BEGIN
  NEW.acknowledged_at := now();
  IF NEW.action = 'retract' THEN
    SELECT * INTO orig FROM critical_result_acks WHERE id = NEW.retracts_id AND action = 'acknowledge';
    IF NOT FOUND THEN RAISE EXCEPTION 'There is no acknowledgement to undo'; END IF;
    IF orig.acknowledged_by IS DISTINCT FROM NEW.acknowledged_by THEN
      RAISE EXCEPTION 'Only % can undo this acknowledgement', orig.acknowledged_by;
    END IF;
    IF orig.acknowledged_at < now() - interval '1 minute' THEN
      RAISE EXCEPTION 'The time to undo this acknowledgement has passed';
    END IF;
    NEW.result_kind := orig.result_kind;
    NEW.result_id := orig.result_id;
    NEW.mrn := orig.mrn;
    NEW.facility_name := orig.facility_name;
    NEW.result_summary := orig.result_summary;
    NEW.resulted_at := orig.resulted_at;
    RETURN NEW;
  END IF;

  IF NEW.result_kind = 'lab' THEN
    SELECT r.mrn, p.facility_name, r.created_at,
           concat_ws(' ', COALESCE(NULLIF(r.test_name, ''), r.panel_name) || ':', r.result_value, r.unit)
      INTO NEW.mrn, NEW.facility_name, NEW.resulted_at, NEW.result_summary
      FROM lab_results r LEFT JOIN patients p ON p.mrn = r.mrn
     WHERE r.id = NEW.result_id AND upper(r.flag) = 'CRITICAL';
  ELSE
    SELECT o.patient_mrn, COALESCE(p.facility_name, o.facility_name), COALESCE(o.resulted_at, o.updated_at),
           o.exam_type || ': ' || o.impression
      INTO NEW.mrn, NEW.facility_name, NEW.resulted_at, NEW.result_summary
      FROM radiology_orders o LEFT JOIN patients p ON p.mrn = o.patient_mrn
     WHERE o.id = NEW.result_id;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'This critical result no longer exists'; END IF;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_critical_result_ack_guard ON public.critical_result_acks;
CREATE TRIGGER trg_critical_result_ack_guard BEFORE INSERT ON public.critical_result_acks
  FOR EACH ROW EXECUTE FUNCTION public.critical_result_ack_guard();

-- 2. Tasks and discharge checks -----------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.clinical_task_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mrn text NOT NULL,
  facility_name text,
  category text NOT NULL CHECK (category IN ('nursing', 'discharge')),
  task_key text NOT NULL CHECK (btrim(task_key) <> ''),
  label text NOT NULL,
  event text NOT NULL CHECK (event IN ('done', 'undone')),
  detail text,
  actor text NOT NULL CHECK (btrim(actor) <> ''),
  actor_role text,
  created_by_type public.provenance_origin NOT NULL DEFAULT 'human',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinical_task_events_mrn_idx ON public.clinical_task_events (mrn, category, created_at);

CREATE OR REPLACE FUNCTION public.clinical_task_event_stamp()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- clock_timestamp(), so a done and its undo never share a time.
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_clinical_task_event_stamp ON public.clinical_task_events;
CREATE TRIGGER trg_clinical_task_event_stamp BEFORE INSERT ON public.clinical_task_events
  FOR EACH ROW EXECUTE FUNCTION public.clinical_task_event_stamp();

-- Row level security as on the neighbouring clinical tables: read and add. No update or delete policy, so the record
-- can only grow; the default table grants are narrowed to match (TRUNCATE is not covered by policies).
ALTER TABLE public.critical_result_acks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_task_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.critical_result_acks, public.clinical_task_events FROM anon, authenticated;
GRANT SELECT, INSERT ON public.critical_result_acks, public.clinical_task_events TO anon, authenticated;
GRANT ALL ON public.critical_result_acks, public.clinical_task_events TO service_role;

DROP POLICY IF EXISTS critical_result_acks_anon_select ON public.critical_result_acks;
CREATE POLICY critical_result_acks_anon_select ON public.critical_result_acks
  FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS critical_result_acks_anon_insert ON public.critical_result_acks;
CREATE POLICY critical_result_acks_anon_insert ON public.critical_result_acks
  FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS clinical_task_events_anon_select ON public.clinical_task_events;
CREATE POLICY clinical_task_events_anon_select ON public.clinical_task_events
  FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS clinical_task_events_anon_insert ON public.clinical_task_events;
CREATE POLICY clinical_task_events_anon_insert ON public.clinical_task_events
  FOR INSERT TO anon, authenticated WITH CHECK (true);

-- 3. Critical results without an acknowledgement --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.open_critical_results(p_facility text DEFAULT NULL, p_mrn text DEFAULT NULL)
 RETURNS TABLE(result_kind text, result_id uuid, mrn text, patient_name text, room text, patient_status text,
               facility_name text, department text, test_name text, result_text text, reference_range text,
               resulted_at timestamptz)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH critical AS (
    SELECT 'lab'::text AS kind, r.id, r.mrn, COALESCE(NULLIF(r.test_name, ''), r.panel_name) AS test,
           concat_ws(' ', r.result_value, r.unit) AS result, r.reference_range AS ref, r.created_at AS at
      FROM lab_results r
     WHERE upper(r.flag) = 'CRITICAL'
    UNION ALL
    SELECT 'imaging', o.id, o.patient_mrn, o.exam_type, o.impression, NULL, COALESCE(o.resulted_at, o.updated_at)
      FROM radiology_orders o
     WHERE lower(o.status) = 'reported' AND o.impression IS NOT NULL
       AND (o.pending_critical
            OR (o.impression ~* '\mcritical (result|finding)' AND o.impression !~* '\mno critical (result|finding)'))
  )
  SELECT c.kind, c.id, c.mrn,
         COALESCE(NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.name, c.mrn),
         p.room, p.status, p.facility_name, p.assigned_department, c.test, c.result, c.ref, c.at
    FROM critical c
    JOIN patients p ON p.mrn = c.mrn
   WHERE (p_facility IS NULL OR p.facility_name = p_facility)
     AND (p_mrn IS NULL OR p.mrn = p_mrn)
     AND NOT EXISTS (
       SELECT 1 FROM critical_result_acks a
        WHERE a.result_kind = c.kind AND a.result_id = c.id AND a.action = 'acknowledge'
          AND NOT EXISTS (SELECT 1 FROM critical_result_acks u WHERE u.retracts_id = a.id))
   ORDER BY c.at, c.id
$function$;
GRANT EXECUTE ON FUNCTION public.open_critical_results(text, text) TO anon, authenticated, service_role;

-- 4. Repeat doses -----------------------------------------------------------------------------------------------------------
ALTER TABLE public.mar_logs ADD COLUMN IF NOT EXISTS medication_order_id uuid;
ALTER TABLE public.mar_logs ADD COLUMN IF NOT EXISTS due_at timestamptz;
-- Two nurses giving the same scheduled dose: the second insert fails.
CREATE UNIQUE INDEX IF NOT EXISTS mar_logs_one_per_due_dose
  ON public.mar_logs (medication_order_id, due_at) WHERE medication_order_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.mar_dose_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  o medication_orders;
  v_mrn text;
  v_name text;
  al record;
BEGIN
  IF NEW.medication_order_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO o FROM medication_orders WHERE id = NEW.medication_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'The medication order no longer exists'; END IF;
  IF upper(btrim(COALESCE(o.status, ''))) <> 'ADMINISTERED' THEN
    RAISE EXCEPTION 'This order is % and cannot be given as a repeat dose', COALESCE(o.status, 'without a status');
  END IF;
  IF btrim(COALESCE(NEW.given_by, '')) = '' THEN RAISE EXCEPTION 'A dose needs the name of the person giving it'; END IF;
  IF NEW.due_at IS NULL THEN RAISE EXCEPTION 'A repeat dose needs its due time'; END IF;

  v_mrn := COALESCE(o.patient_mrn, o.mrn);
  v_name := COALESCE(NULLIF(o.medication_name, ''), NULLIF(o.drug_name, ''), o.medication, o.drug, o.name);
  IF EXISTS (SELECT 1 FROM clinical_safety_alerts a
              WHERE a.medication_order_id = o.id AND a.status IN ('Pending Review', 'Rejected')) THEN
    RAISE EXCEPTION '% has a safety alert that is open or was upheld', v_name;
  END IF;
  SELECT * INTO al FROM medication_allergy_conflict(
    v_mrn, array_remove(ARRAY[NULLIF(btrim(o.rxnorm_code), ''), NULLIF(btrim(o.ingredient_rxcui), '')], NULL), v_name);
  IF FOUND AND NOT EXISTS (SELECT 1 FROM clinical_safety_alerts a
                            WHERE a.medication_order_id = o.id AND a.rule_id = 'rule1-drug-allergy'
                              AND a.status = 'Overridden') THEN
    RAISE EXCEPTION '% conflicts with the charted % allergy', v_name, al.allergy;
  END IF;

  NEW.mrn := v_mrn;
  NEW.patient_mrn := v_mrn;
  NEW.medication_name := v_name;
  NEW.given_at := now();
  NEW.administered_at := now();
  NEW.administered_by := NEW.given_by;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_mar_dose_gate ON public.mar_logs;
CREATE TRIGGER trg_mar_dose_gate BEFORE INSERT ON public.mar_logs
  FOR EACH ROW EXECUTE FUNCTION public.mar_dose_gate();

-- 5. Live updates and retention ------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH t IN ARRAY ARRAY['critical_result_acks', 'clinical_task_events'] LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
      END IF;
    END LOOP;
  END IF;
END $$;

-- Kept as long as the results they belong to: past the retention window and only once the patient has left.
INSERT INTO public.data_retention_policies (table_name, mode, ts_column, mrn_column, purge_order, guard_active_patient, enabled)
VALUES ('critical_result_acks', 'row', 'acknowledged_at', 'mrn', 40, true, true),
       ('clinical_task_events', 'row', 'created_at', 'mrn', 40, true, true)
ON CONFLICT (table_name) DO NOTHING;
