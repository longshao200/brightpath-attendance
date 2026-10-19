-- A single QR identity remains owned by its Regular (or independent Extra).
-- The effective occurrence controls Attendance, policy and the existing timer.
ALTER TABLE brightpath.lesson_qr_credentials ADD COLUMN active_lesson_instance_id text REFERENCES brightpath.lesson_instances(id);
--> statement-breakpoint
-- Preserve existing Replacement countdowns. Prefer an already printed Regular
-- token, and never rewrite Attendance, Notes or legacy Session credentials.
UPDATE brightpath.lesson_qr_credentials SET (active_lesson_instance_id,revision,first_check_in_at,duration_minutes,qr_expires_at,revoked)=
 (SELECT r.id,old.revision,old.first_check_in_at,old.duration_minutes,old.qr_expires_at,
  CASE WHEN old.revoked=1 OR lesson_qr_credentials.revoked=1 THEN 1 ELSE 0 END
  FROM brightpath.lesson_qr_credentials old JOIN brightpath.lesson_instances r ON r.id=old.lesson_instance_id
  WHERE r.replaces_lesson_id=lesson_qr_credentials.lesson_instance_id AND r.id IN (SELECT r.id FROM brightpath.lesson_instances r JOIN brightpath.lesson_instances original ON original.id=r.replaces_lesson_id
 WHERE r.type='REPLACEMENT' AND r.status!='CANCELLED' AND original.type='REGULAR' AND original.status='REPLACED'
 AND r.class_id=original.class_id AND COALESCE(r.class_slot_id,'')=COALESCE(original.class_slot_id,'')
 AND NOT EXISTS(SELECT 1 FROM brightpath.attendance_sessions ats WHERE ats.lesson_instance_id=original.id)
 AND (SELECT COUNT(*) FROM brightpath.lesson_instances other WHERE other.replaces_lesson_id=original.id AND other.status!='CANCELLED')=1))
 WHERE first_check_in_at IS NULL AND lesson_instance_id IN
 (SELECT r.replaces_lesson_id FROM brightpath.lesson_instances r JOIN brightpath.lesson_qr_credentials old ON old.lesson_instance_id=r.id WHERE r.id IN (SELECT r.id FROM brightpath.lesson_instances r JOIN brightpath.lesson_instances original ON original.id=r.replaces_lesson_id
 WHERE r.type='REPLACEMENT' AND r.status!='CANCELLED' AND original.type='REGULAR' AND original.status='REPLACED'
 AND r.class_id=original.class_id AND COALESCE(r.class_slot_id,'')=COALESCE(original.class_slot_id,'')
 AND NOT EXISTS(SELECT 1 FROM brightpath.attendance_sessions ats WHERE ats.lesson_instance_id=original.id)
 AND (SELECT COUNT(*) FROM brightpath.lesson_instances other WHERE other.replaces_lesson_id=original.id AND other.status!='CANCELLED')=1));
--> statement-breakpoint
-- If the source was never issued, move the existing identity instead of issuing
-- a second credential. Unique token hashes remain unique throughout the upgrade.
UPDATE brightpath.lesson_qr_credentials SET active_lesson_instance_id=lesson_instance_id,
 lesson_instance_id=(SELECT r.replaces_lesson_id FROM brightpath.lesson_instances r WHERE r.id=lesson_qr_credentials.lesson_instance_id)
 WHERE lesson_instance_id IN (SELECT r.id FROM brightpath.lesson_instances r JOIN brightpath.lesson_instances original ON original.id=r.replaces_lesson_id
 WHERE r.type='REPLACEMENT' AND r.status!='CANCELLED' AND original.type='REGULAR' AND original.status='REPLACED'
 AND r.class_id=original.class_id AND COALESCE(r.class_slot_id,'')=COALESCE(original.class_slot_id,'')
 AND NOT EXISTS(SELECT 1 FROM brightpath.attendance_sessions ats WHERE ats.lesson_instance_id=original.id)
 AND (SELECT COUNT(*) FROM brightpath.lesson_instances other WHERE other.replaces_lesson_id=original.id AND other.status!='CANCELLED')=1) AND NOT EXISTS
 (SELECT 1 FROM brightpath.lesson_instances r JOIN brightpath.lesson_qr_credentials original ON original.lesson_instance_id=r.replaces_lesson_id WHERE r.id=lesson_qr_credentials.lesson_instance_id);
--> statement-breakpoint
DELETE FROM brightpath.lesson_qr_credentials WHERE lesson_instance_id IN (SELECT r.id FROM brightpath.lesson_instances r JOIN brightpath.lesson_instances original ON original.id=r.replaces_lesson_id
 WHERE r.type='REPLACEMENT' AND r.status!='CANCELLED' AND original.type='REGULAR' AND original.status='REPLACED'
 AND r.class_id=original.class_id AND COALESCE(r.class_slot_id,'')=COALESCE(original.class_slot_id,'')
 AND NOT EXISTS(SELECT 1 FROM brightpath.attendance_sessions ats WHERE ats.lesson_instance_id=original.id)
 AND (SELECT COUNT(*) FROM brightpath.lesson_instances other WHERE other.replaces_lesson_id=original.id AND other.status!='CANCELLED')=1)
 AND EXISTS(SELECT 1 FROM brightpath.lesson_instances r JOIN brightpath.lesson_qr_credentials original ON original.lesson_instance_id=r.replaces_lesson_id AND original.active_lesson_instance_id=r.id WHERE r.id=lesson_qr_credentials.lesson_instance_id);
--> statement-breakpoint
CREATE UNIQUE INDEX lesson_qr_effective_lesson_unique ON brightpath.lesson_qr_credentials(COALESCE(active_lesson_instance_id,lesson_instance_id));
--> statement-breakpoint
-- Exact-source routing must not scan the lesson history on each student check-in.
CREATE INDEX lesson_instances_replaces_lesson_idx ON brightpath.lesson_instances(replaces_lesson_id);
