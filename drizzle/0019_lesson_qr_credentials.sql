-- Printable issuance is independent of Attendance; no sessions or records are created here.
ALTER TABLE teachers ADD COLUMN qr_expiry_minutes integer NOT NULL DEFAULT 15 CONSTRAINT teachers_qr_expiry_minutes_check CHECK (qr_expiry_minutes IN (5,10,15,20,30));
--> statement-breakpoint
ALTER TABLE lesson_instances ADD COLUMN qr_revision integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE lesson_qr_credentials (
 lesson_instance_id text PRIMARY KEY REFERENCES lesson_instances(id) ON DELETE CASCADE,
 token_hash text NOT NULL UNIQUE,
 access_code text NOT NULL,
 revision integer NOT NULL,
 revoked integer NOT NULL DEFAULT 0,
 first_check_in_at text,
 duration_minutes integer,
 qr_expires_at text,
 lock_version integer NOT NULL DEFAULT 0 CONSTRAINT lesson_qr_credentials_lock_version_check CHECK (lock_version>=0)
);
--> statement-breakpoint
-- Preserve existing QR URLs and never extend an already issued legacy deadline.
INSERT INTO lesson_qr_credentials(lesson_instance_id,token_hash,access_code,revision,first_check_in_at,duration_minutes,qr_expires_at)
 SELECT s.lesson_instance_id,s.qr_token_hash,s.qr_access_code,0,s.first_checkin,15,
 CASE WHEN s.first_checkin IS NOT NULL AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ',s.first_checkin,'+15 minutes')
      THEN strftime('%Y-%m-%dT%H:%M:%fZ',s.first_checkin,'+15 minutes') ELSE s.expires_at END
 FROM (SELECT ats.*,(SELECT MIN(ar.check_in_time) FROM attendance_records ar WHERE ar.attendance_session_id=ats.id AND ar.method='QR') AS first_checkin
       FROM attendance_sessions ats) s;
--> statement-breakpoint
CREATE TRIGGER lesson_qr_revision AFTER UPDATE ON lesson_instances WHEN OLD.class_id IS NOT NEW.class_id OR OLD.class_slot_id IS NOT NEW.class_slot_id OR OLD.teacher_id IS NOT NEW.teacher_id OR OLD.substitute_teacher_id IS NOT NEW.substitute_teacher_id OR OLD.type IS NOT NEW.type OR OLD.status IS NOT NEW.status OR OLD.lesson_date IS NOT NEW.lesson_date OR OLD.start_time IS NOT NEW.start_time OR OLD.end_time IS NOT NEW.end_time OR OLD.replaces_lesson_id IS NOT NEW.replaces_lesson_id OR OLD.original_occurrence_date IS NOT NEW.original_occurrence_date
BEGIN UPDATE lesson_instances SET qr_revision=OLD.qr_revision+1 WHERE id=NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER class_qr_revoke AFTER UPDATE OF status ON classes WHEN OLD.status IS NOT NEW.status
BEGIN UPDATE lesson_qr_credentials SET revoked=1 WHERE lesson_instance_id IN (SELECT id FROM lesson_instances WHERE class_id=NEW.id); END;
