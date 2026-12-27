CREATE INDEX appointment_schedule
ON appointments (doctor_id, appointment_date, appointment_time);

CREATE OR REPLACE FUNCTION prevent_appointment_overlap()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status <> 'Cancelled' AND EXISTS (
    SELECT 1 FROM appointments
    WHERE doctor_id = NEW.doctor_id
      AND appointment_date = NEW.appointment_date
      AND status <> 'Cancelled'
      AND id <> NEW.id
      AND ABS(EXTRACT(EPOCH FROM (appointment_time - NEW.appointment_time)) / 60) < 30
  ) THEN
    RAISE EXCEPTION 'appointment_conflict';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER prevent_appointment_overlap
BEFORE INSERT OR UPDATE ON appointments
FOR EACH ROW EXECUTE FUNCTION prevent_appointment_overlap();
