-- PROPOSED STAGING-ONLY MIGRATION. Review and apply manually; deployment does not run migrations.
SET search_path TO brightpath, public;

ALTER TABLE teachers DROP CONSTRAINT teachers_status_check;
UPDATE teachers SET status = 'PENDING_ACTIVATION' WHERE status = 'PENDING';
ALTER TABLE teachers ADD CONSTRAINT teachers_status_check
  CHECK (status IN ('PENDING_ACTIVATION', 'ACTIVE', 'DISABLED'));

CREATE TABLE email_deliveries (
  id text PRIMARY KEY,
  occurrence_key text NOT NULL,
  reminder_type text NOT NULL CHECK (reminder_type IN ('CLASS_30_MIN', 'CLASS_5_MIN', 'CLASS_END_5_MIN')),
  recipient_email text NOT NULL,
  status text NOT NULL CHECK (status IN ('SENDING', 'SENT', 'FAILED')),
  scheduled_for timestamptz NOT NULL,
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  last_attempt_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  provider_message_id text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (occurrence_key, reminder_type)
);
CREATE INDEX email_deliveries_retry_idx ON email_deliveries (status, scheduled_for);
