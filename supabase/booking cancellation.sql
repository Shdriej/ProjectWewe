CREATE OR REPLACE FUNCTION public.stamp_booking_cancellation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status
     AND NEW.status = 'cancelled' THEN
    NEW.cancelled_at := now();
    NEW.cancelled_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS booking_cancellation_audit ON public.bookings;

CREATE TRIGGER booking_cancellation_audit
BEFORE UPDATE OF status ON public.bookings
FOR EACH ROW
EXECUTE FUNCTION public.stamp_booking_cancellation();