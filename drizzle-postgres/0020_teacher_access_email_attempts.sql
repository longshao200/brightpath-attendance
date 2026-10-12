CREATE TABLE "brightpath"."teacher_access_email_attempts" (
  teacher_id text PRIMARY KEY REFERENCES "brightpath"."teachers"(id) ON DELETE CASCADE,
  attempt_id text NOT NULL,
  last_attempt_at timestamptz NOT NULL,
  status text NOT NULL,
  email_type text NOT NULL,
  recipient_email text NOT NULL,
  provider_message_id text,
  provider_status integer,
  error_code text
);
