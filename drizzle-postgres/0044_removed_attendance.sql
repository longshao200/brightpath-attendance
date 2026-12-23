CREATE TABLE IF NOT EXISTS brightpath.removed_attendance (
 session_id TEXT PRIMARY KEY, lesson_instance_id TEXT NOT NULL, class_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('REMOVED','RESTORED')),
 present_count INTEGER NOT NULL DEFAULT 0, absent_count INTEGER NOT NULL DEFAULT 0,
 snapshot_json TEXT NOT NULL,
 removed_by TEXT, removed_at TEXT NOT NULL, restored_by TEXT, restored_at TEXT
);
CREATE INDEX IF NOT EXISTS removed_attendance_status_idx ON brightpath.removed_attendance(status, removed_at);
CREATE INDEX IF NOT EXISTS removed_attendance_lesson_idx ON brightpath.removed_attendance(lesson_instance_id, status);

ALTER TABLE brightpath.removed_attendance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brightpath.removed_attendance FROM anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON brightpath.removed_attendance TO service_role;
