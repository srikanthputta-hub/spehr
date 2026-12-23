-- Order basket (src/lib/order-basket.ts): what order entry records that had no place in the database.
--
--   1. order_favorites: the orders each clinician starred.
--   2. The details of an order: duration and indication (medications), priority and specimen (labs), priority (imaging).
--   3. A discontinued order ('Cancelled') is final and out of the way: automation that read the order just before it was
--      stopped cannot move it on, and the same drug or test can be ordered again.
-- Existing rows are left as they are. Safe to run more than once.

-- 1. Favourites. Same open access as the order tables they are used with: the app has no per-user database login, so
--    the clinician's name is a label, not a permission.
CREATE TABLE IF NOT EXISTS public.order_favorites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinician_name text NOT NULL CHECK (btrim(clinician_name) <> ''),
  item_key text NOT NULL,
  label text NOT NULL,
  item jsonb NOT NULL CHECK (jsonb_typeof(item) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinician_name, item_key)
);
ALTER TABLE public.order_favorites ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.order_favorites TO anon, authenticated;
GRANT ALL ON public.order_favorites TO service_role;
DROP POLICY IF EXISTS order_favorites_all ON public.order_favorites;
CREATE POLICY order_favorites_all ON public.order_favorites
  FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

-- 2. Order details. Nullable: orders placed by the simulation do not state them.
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS duration text;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS indication text;
ALTER TABLE public.lab_orders ADD COLUMN IF NOT EXISTS priority text;
ALTER TABLE public.lab_orders ADD COLUMN IF NOT EXISTS specimen text;
ALTER TABLE public.radiology_orders ADD COLUMN IF NOT EXISTS priority text;

-- 3a. One open order per drug and per test, as before, but a cancelled one no longer counts as open.
DROP INDEX IF EXISTS public.medication_orders_inflight_unique;
CREATE UNIQUE INDEX medication_orders_inflight_unique
  ON public.medication_orders (patient_mrn, COALESCE(medication_name, drug_name))
  WHERE patient_mrn IS NOT NULL
    AND status IS DISTINCT FROM 'Administered'
    AND status IS DISTINCT FROM 'Home Medication'
    AND status IS DISTINCT FROM 'Cancelled';
DROP INDEX IF EXISTS public.lab_orders_inflight_unique;
CREATE UNIQUE INDEX lab_orders_inflight_unique
  ON public.lab_orders (patient_mrn, test_type)
  WHERE patient_mrn IS NOT NULL
    AND status <> ALL (ARRAY['Reported', 'Resulted', 'Completed', 'Cancelled']);

-- 3b. Cancelled is final. The whole update is skipped, so no result or administration time is written to it either.
--     The trigger name sorts before trg_medication_safety_gate, so the gate never sees such an update.
CREATE OR REPLACE FUNCTION public.keep_cancelled_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN NULL;
END $function$;

DROP TRIGGER IF EXISTS trg_cancelled_is_final ON public.medication_orders;
CREATE TRIGGER trg_cancelled_is_final BEFORE UPDATE ON public.medication_orders
  FOR EACH ROW WHEN (OLD.status = 'Cancelled' AND NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.keep_cancelled_order();
DROP TRIGGER IF EXISTS trg_cancelled_is_final ON public.lab_orders;
CREATE TRIGGER trg_cancelled_is_final BEFORE UPDATE ON public.lab_orders
  FOR EACH ROW WHEN (OLD.status = 'Cancelled' AND NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.keep_cancelled_order();
DROP TRIGGER IF EXISTS trg_cancelled_is_final ON public.radiology_orders;
CREATE TRIGGER trg_cancelled_is_final BEFORE UPDATE ON public.radiology_orders
  FOR EACH ROW WHEN (OLD.status = 'Cancelled' AND NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.keep_cancelled_order();

-- PostgREST: see the new table and columns now.
NOTIFY pgrst, 'reload schema';
