CREATE TABLE IF NOT EXISTS brightpath.lesson_recordings (
 lesson_instance_id TEXT PRIMARY KEY, attendance_session_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('PENDING','READY','REVIEW','NOT_FOUND','NO_ACCESS','MANUAL')),
 provider_account_key TEXT, zoom_meeting_id TEXT, window_start TEXT, window_end TEXT,
 links_json TEXT NOT NULL DEFAULT '[]', candidates_json TEXT NOT NULL DEFAULT '[]',
 attempts INTEGER NOT NULL DEFAULT 0, next_check_at TEXT, last_checked_at TEXT, last_error TEXT,
 updated_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lesson_recordings_due_idx ON brightpath.lesson_recordings(status, next_check_at);
CREATE INDEX IF NOT EXISTS lesson_recordings_meeting_idx ON brightpath.lesson_recordings(provider_account_key, zoom_meeting_id);

ALTER TABLE brightpath.lesson_recordings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brightpath.lesson_recordings FROM anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON brightpath.lesson_recordings TO service_role;
