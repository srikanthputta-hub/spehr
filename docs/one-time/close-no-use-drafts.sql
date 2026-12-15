-- One-time cleanup: withdraw authoring packets that nothing in spehr uses.
-- ---------------------------------------------------------------------------
-- NOT a migration and NOT run automatically. A person runs it once, by hand, in the Supabase SQL editor
-- (project qxyvmvtecnnwqeqaouzh), after reading the preview.
--
-- What it closes: packets in draft or ready_to_author with NO use, the same test as `packetHasUse`
-- (src/lib/vsac-packets.ts and auto-terminologist-cycle.ts): consumer_ref.dependency_ids is empty or missing AND
-- consumer_ref.revises is not set. Requirement briefs (consumer_ref.requirement) always have a consumer and are never
-- touched; neither are needs_clinical_decision packets (drug-allergy classes a person is deciding), anything a person
-- or the vs agent is working on (authoring_in_vsac and later), or terminal packets.
-- As of 2026-12-15 this matched ~16 generic drafts ("Clinical finding", "Sudden onset", "Weariness", ...).
--
-- How: through packet_transition(..., 'withdrawn', ...), the only path that may change a status; it requires a note
-- and writes the audit row. The packet's request keeps its packet (unique request_id), so the draft pass does not
-- re-create it. Nothing else is changed.
--
-- Undo: a withdrawn packet is terminal. To bring one back, its request has to be re-filed (new packet).

-- 1. Preview: read this first.
SELECT id, slug, title, status, verification_status, source
  FROM public.vsac_authoring_packets p
 WHERE p.status IN ('draft', 'ready_to_author')
   AND NOT (p.consumer_ref ? 'requirement')
   AND p.consumer_ref -> 'revises' IS NULL
   AND (CASE WHEN jsonb_typeof(p.consumer_ref -> 'dependency_ids') = 'array'
             THEN jsonb_array_length(p.consumer_ref -> 'dependency_ids') ELSE 0 END) = 0
 ORDER BY status, title;

-- 2. Withdraw them (one transaction; stops on the first error).
BEGIN;
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT id
      FROM public.vsac_authoring_packets p
     WHERE p.status IN ('draft', 'ready_to_author')
       AND NOT (p.consumer_ref ? 'requirement')
       AND p.consumer_ref -> 'revises' IS NULL
       AND (CASE WHEN jsonb_typeof(p.consumer_ref -> 'dependency_ids') = 'array'
                 THEN jsonb_array_length(p.consumer_ref -> 'dependency_ids') ELSE 0 END) = 0
  LOOP
    PERFORM public.packet_transition(
      r.id, 'withdrawn', 'one-time cleanup',
      'No use: nothing in spehr waits for this value set (no consumer dependency, not a revision). Withdrawn so only sets with a consumer are authored.');
  END LOOP;
END $$;
COMMIT;
