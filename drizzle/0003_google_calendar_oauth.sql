CREATE TABLE `google_calendar_oauth_states` (
  `id` text PRIMARY KEY NOT NULL,
  `state_hash` text NOT NULL,
  `account_id` text NOT NULL REFERENCES `accounts`(`id`),
  `teacher_id` text NOT NULL REFERENCES `teachers`(`id`),
  `session_token_hash` text NOT NULL,
  `expires_at` text NOT NULL,
  `used_at` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX `google_calendar_oauth_states_hash_unique` ON `google_calendar_oauth_states` (`state_hash`);
CREATE TABLE `teacher_calendar_connections` (
  `id` text PRIMARY KEY NOT NULL,
  `teacher_id` text NOT NULL REFERENCES `teachers`(`id`),
  `provider` text DEFAULT 'GOOGLE' NOT NULL,
  `google_account_email` text,
  `calendar_id` text DEFAULT 'primary' NOT NULL,
  `calendar_name` text,
  `access_token` text NOT NULL,
  `refresh_token` text,
  `token_expires_at` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX `teacher_calendar_connections_teacher_unique` ON `teacher_calendar_connections` (`teacher_id`);
