-- Opaque idempotency receipt and in-transaction removal guard; contains no Teacher profile.
CREATE TABLE "brightpath"."teacher_permanent_removals" (
  teacher_id text PRIMARY KEY,
  operation_id text NOT NULL,
  confirmed_status text NOT NULL CONSTRAINT teacher_permanent_removals_status_check CHECK (confirmed_status = 'DISABLED'),
  removed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE FUNCTION brightpath.reject_removed_teacher_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM brightpath.teacher_permanent_removals WHERE teacher_id=NEW.id) THEN
    RAISE EXCEPTION 'Teacher was permanently removed; register a new identity.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER teachers_no_removed_identity BEFORE INSERT ON brightpath.teachers
FOR EACH ROW EXECUTE FUNCTION brightpath.reject_removed_teacher_identity();
