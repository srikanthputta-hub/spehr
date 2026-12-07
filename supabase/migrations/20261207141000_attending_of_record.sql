-- The attending of record for a patient: the same person on every surface (orders, notes, reports).
-- Mirrors attendingFor() in src/lib/medical-staff.ts: a non-consultant physician of the facility chosen by
-- a 32-bit FNV-1a hash of "<mrn>|attending", among those of the patient's department when there are any.
CREATE OR REPLACE FUNCTION public.fnv1a32(s text) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE h bigint := 2166136261; b int;
BEGIN
  FOREACH b IN ARRAY (SELECT array_agg(get_byte(convert_to(s, 'UTF8'), i)) FROM generate_series(0, octet_length(convert_to(s, 'UTF8')) - 1) i) LOOP
    h := (h # b);
    h := (h * 16777619) % 4294967296;
  END LOOP;
  RETURN h;
END $$;

CREATE OR REPLACE FUNCTION public.attending_of_record(p_mrn text, p_facility text, p_department text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE names text[]; matched text[];
BEGIN
  SELECT array_agg(name ORDER BY extension) INTO names FROM public.staff_roster
   WHERE facility = p_facility AND role = 'physician' AND active AND NOT is_consultant;
  IF names IS NULL THEN
    SELECT array_agg(name ORDER BY facility, extension) INTO names FROM public.staff_roster
     WHERE role = 'physician' AND active AND NOT is_consultant;
  END IF;
  IF names IS NULL THEN RETURN 'Attending Physician'; END IF;
  IF p_department IS NOT NULL THEN
    SELECT array_agg(name ORDER BY extension) INTO matched FROM public.staff_roster
     WHERE facility = p_facility AND role = 'physician' AND active AND NOT is_consultant AND department = p_department;
    IF matched IS NOT NULL THEN names := matched; END IF;
  END IF;
  RETURN names[1 + (public.fnv1a32(p_mrn || '|attending') % array_length(names, 1))::int];
END $$;
REVOKE ALL ON FUNCTION public.attending_of_record(text, text, text) FROM PUBLIC, anon, authenticated;

-- The automated discharge summary was signed "Ghost AI - Auto Discharge"; it is now signed by the patient's attending.
CREATE OR REPLACE FUNCTION public.clinical_notes_attribute_author() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE f text; d text;
BEGIN
  IF NEW.author = 'Ghost AI - Auto Discharge' THEN
    SELECT facility_name, assigned_department INTO f, d FROM public.patients WHERE mrn = NEW.mrn;
    NEW.author := public.attending_of_record(NEW.mrn, f, d);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS clinical_notes_attribute_author ON public.clinical_notes;
CREATE TRIGGER clinical_notes_attribute_author BEFORE INSERT ON public.clinical_notes
  FOR EACH ROW EXECUTE FUNCTION public.clinical_notes_attribute_author();
