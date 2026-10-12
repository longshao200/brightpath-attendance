-- Durable retry receipt and transactional completeness guard; no Student scope change.
CREATE TABLE student_removal_operations (
  id text PRIMARY KEY NOT NULL,
  requested_by_account_id text,
  student_ids text NOT NULL,
  student_count integer NOT NULL CHECK (student_count BETWEEN 1 AND 200),
  validated_count integer NOT NULL,
  completed integer NOT NULL DEFAULT 0 CHECK (completed IN (0,1)),
  affected_class_ids text NOT NULL DEFAULT '[]',
  stage_started_ms integer,
  snapshot_ms integer NOT NULL DEFAULT 0,
  database_ms integer NOT NULL DEFAULT 0,
  expires_at text NOT NULL,
  created_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT student_removal_complete_check CHECK (validated_count=student_count)
);
