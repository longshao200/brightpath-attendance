CREATE TABLE "brightpath"."google_calendar_oauth_states" (
  "id" text PRIMARY KEY NOT NULL,
  "state_hash" text NOT NULL UNIQUE,
  "account_id" text NOT NULL REFERENCES "brightpath"."accounts"("id"),
  "teacher_id" text NOT NULL REFERENCES "brightpath"."teachers"("id"),
  "session_token_hash" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "brightpath"."teacher_calendar_connections" (
  "id" text PRIMARY KEY NOT NULL,
  "teacher_id" text NOT NULL UNIQUE REFERENCES "brightpath"."teachers"("id"),
  "provider" text DEFAULT 'GOOGLE' NOT NULL,
  "google_account_email" text,
  "calendar_id" text DEFAULT 'primary' NOT NULL,
  "calendar_name" text,
  "access_token" text NOT NULL,
  "refresh_token" text,
  "token_expires_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
