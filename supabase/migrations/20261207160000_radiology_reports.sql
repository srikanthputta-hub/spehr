-- Radiology reports that read like a radiologist's: composed at order time from the diagnosis scenario (the app
-- stores them as pending_*), released by the scheduled job, signed by the facility's radiologist.

ALTER TABLE public.radiology_orders
  ADD COLUMN IF NOT EXISTS pending_report text,
  ADD COLUMN IF NOT EXISTS pending_impression text,
  ADD COLUMN IF NOT EXISTS pending_critical boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS accession_no text;

CREATE SEQUENCE IF NOT EXISTS public.radiology_accession_seq START 100001;

CREATE OR REPLACE FUNCTION public.radiology_orders_set_accession() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.accession_no IS NULL THEN
    NEW.accession_no := 'RAD' || to_char(now(), 'YY') || lpad(nextval('public.radiology_accession_seq')::text, 6, '0');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS radiology_orders_set_accession ON public.radiology_orders;
CREATE TRIGGER radiology_orders_set_accession BEFORE INSERT ON public.radiology_orders
  FOR EACH ROW EXECUTE FUNCTION public.radiology_orders_set_accession();

UPDATE public.radiology_orders SET accession_no = 'RAD' || to_char(created_at, 'YY') || lpad(nextval('public.radiology_accession_seq')::text, 6, '0')
 WHERE accession_no IS NULL;

-- Same choice as radiologistFor() in the app: the facility's radiologists (the network's when it has none), picked
-- from the order key so a study always has the same reader.
CREATE OR REPLACE FUNCTION public.radiologist_of_record(p_facility text, p_seed text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE names text[];
BEGIN
  SELECT array_agg(name ORDER BY extension) INTO names FROM public.staff_roster
   WHERE facility = p_facility AND role = 'radiologist' AND active;
  IF names IS NULL THEN
    SELECT array_agg(name ORDER BY facility, extension) INTO names FROM public.staff_roster
     WHERE role = 'radiologist' AND active;
  END IF;
  IF names IS NULL THEN RETURN 'Radiology'; END IF;
  RETURN names[1 + (public.fnv1a32(p_seed || '|radiologist') % array_length(names, 1))::int];
END $$;
REVOKE ALL ON FUNCTION public.radiologist_of_record(text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.auto_report_pending_radiology_orders() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r RECORD;
  v_reader text;
  v_impression text;
  v_report text;
  automation_on boolean;
BEGIN
  SELECT COALESCE(automation_enabled, true) INTO automation_on FROM public.system_settings WHERE id = 1;
  IF automation_on IS NULL THEN automation_on := true; END IF;
  IF NOT automation_on THEN RETURN; END IF;

  FOR r IN
    SELECT id, patient_mrn, facility_name, exam_type, modality, body_part, clinical_indication,
           pending_report, pending_impression
      FROM public.radiology_orders
     WHERE status IN ('ordered', 'Ordered', 'ORDERED', 'pending', 'Pending', 'PENDING')
       AND resulted_at IS NULL
       AND ordered_at < now() - interval '2 minutes'
     ORDER BY ordered_at ASC
     LIMIT 25
  LOOP
    v_reader := public.radiologist_of_record(r.facility_name, COALESCE(r.patient_mrn, '') || '|' || COALESCE(r.exam_type, ''));
    IF r.pending_report IS NOT NULL AND r.pending_report <> '' THEN
      v_report := r.pending_report;
      v_impression := COALESCE(NULLIF(r.pending_impression, ''), 'See report.');
    ELSE
      -- Studies ordered outside the diagnosis scenarios (manual orders, older rows) get a plain normal read.
      v_impression := 'No acute ' || LOWER(COALESCE(r.body_part, 'imaging')) || ' abnormality.';
      v_report := 'EXAM: ' || COALESCE(r.exam_type, 'Imaging study') || E'\n'
        || 'CLINICAL INDICATION: ' || COALESCE(NULLIF(r.clinical_indication, ''), 'Not provided.') || E'\n'
        || 'COMPARISON: None available.' || E'\n\n'
        || E'FINDINGS:\nNo acute abnormality is identified within the imaged field of view. No fracture, mass effect or acute inflammatory change.' || E'\n\n'
        || E'IMPRESSION:\n' || v_impression;
    END IF;
    v_report := v_report || E'\n\n'
      || 'Electronically signed by ' || v_reader || ', Radiology, ' || COALESCE(r.facility_name, '') || E'\n'
      || 'Report released ' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC';

    UPDATE public.radiology_orders
       SET status = 'Reported',
           resulted_at = now(),
           reported_by = v_reader,
           impression = COALESCE(NULLIF(impression, ''), v_impression),
           report_text = COALESCE(NULLIF(report_text, ''), v_report),
           updated_at = now()
     WHERE id = r.id;
  END LOOP;
END $$;
