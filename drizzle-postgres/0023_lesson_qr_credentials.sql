-- Printable issuance is independent of Attendance; no sessions or records are created here.
ALTER TABLE brightpath.teachers ADD COLUMN qr_expiry_minutes integer NOT NULL DEFAULT 15 CONSTRAINT teachers_qr_expiry_minutes_check CHECK (qr_expiry_minutes IN (5,10,15,20,30));
--> statement-breakpoint
ALTER TABLE brightpath.lesson_instances ADD COLUMN qr_revision integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE brightpath.lesson_qr_credentials (
 lesson_instance_id text PRIMARY KEY REFERENCES brightpath.lesson_instances(id) ON DELETE CASCADE,
 token_hash text NOT NULL UNIQUE,
 access_code text NOT NULL,
 revision integer NOT NULL,
 revoked integer NOT NULL DEFAULT 0,
 first_check_in_at timestamptz,
 duration_minutes integer,
 qr_expires_at timestamptz,
 lock_version integer NOT NULL DEFAULT 0 CONSTRAINT lesson_qr_credentials_lock_version_check CHECK (lock_version>=0)
);
--> statement-breakpoint
-- Preserve existing QR URLs and never extend an already issued legacy deadline.
INSERT INTO brightpath.lesson_qr_credentials(lesson_instance_id,token_hash,access_code,revision,first_check_in_at,duration_minutes,qr_expires_at)
 SELECT s.lesson_instance_id,s.qr_token_hash,s.qr_access_code,0,s.first_checkin,15,
 CASE WHEN s.first_checkin IS NOT NULL AND s.expires_at > s.first_checkin + interval '15 minutes'
      THEN s.first_checkin + interval '15 minutes' ELSE s.expires_at END
 FROM (SELECT ats.*,(SELECT MIN(ar.check_in_time) FROM brightpath.attendance_records ar WHERE ar.attendance_session_id=ats.id AND ar.method='QR') AS first_checkin
       FROM brightpath.attendance_sessions ats) s;
--> statement-breakpoint
CREATE FUNCTION brightpath.invalidate_lesson_qr_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=brightpath,public AS $$
BEGIN
 IF OLD.class_id IS DISTINCT FROM NEW.class_id OR OLD.class_slot_id IS DISTINCT FROM NEW.class_slot_id OR OLD.teacher_id IS DISTINCT FROM NEW.teacher_id OR OLD.substitute_teacher_id IS DISTINCT FROM NEW.substitute_teacher_id OR OLD.type IS DISTINCT FROM NEW.type OR OLD.status IS DISTINCT FROM NEW.status OR OLD.lesson_date IS DISTINCT FROM NEW.lesson_date OR OLD.start_time IS DISTINCT FROM NEW.start_time OR OLD.end_time IS DISTINCT FROM NEW.end_time OR OLD.replaces_lesson_id IS DISTINCT FROM NEW.replaces_lesson_id OR OLD.original_occurrence_date IS DISTINCT FROM NEW.original_occurrence_date THEN NEW.qr_revision := OLD.qr_revision + 1; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER lesson_qr_revision BEFORE UPDATE ON brightpath.lesson_instances FOR EACH ROW EXECUTE FUNCTION brightpath.invalidate_lesson_qr_revision();
--> statement-breakpoint
CREATE FUNCTION brightpath.revoke_class_qr_credentials() RETURNS trigger LANGUAGE plpgsql SET search_path=brightpath,public AS $$
BEGIN
 IF OLD.status IS DISTINCT FROM NEW.status THEN
 UPDATE brightpath.lesson_qr_credentials SET revoked=1 WHERE lesson_instance_id IN (SELECT id FROM brightpath.lesson_instances WHERE class_id=NEW.id);
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER class_qr_revoke AFTER UPDATE OF status ON brightpath.classes FOR EACH ROW EXECUTE FUNCTION brightpath.revoke_class_qr_credentials();

--> statement-breakpoint
ALTER TABLE brightpath.lesson_qr_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brightpath.lesson_qr_credentials FROM anon,authenticated;
