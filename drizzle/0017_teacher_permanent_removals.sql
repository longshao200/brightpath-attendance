-- Opaque idempotency receipt and in-transaction removal guard; contains no Teacher profile.
CREATE TABLE teacher_permanent_removals (
  teacher_id text PRIMARY KEY,
  operation_id text NOT NULL,
  confirmed_status text NOT NULL CONSTRAINT teacher_permanent_removals_status_check CHECK (confirmed_status = 'DISABLED'),
  removed_at text NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
-- Registering the same email is allowed; reusing an erased identity is not.
CREATE TRIGGER teachers_no_removed_identity BEFORE INSERT ON teachers
WHEN EXISTS (SELECT 1 FROM teacher_permanent_removals WHERE teacher_id=NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'Teacher was permanently removed; register a new identity.');
END;
