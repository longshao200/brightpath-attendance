CREATE TABLE `zoom_class_mappings` (
  `zoom_meeting_id` text PRIMARY KEY NOT NULL,
  `class_id` text REFERENCES `classes`(`id`),
  `zoom_host_id` text,
  `zoom_topic_snapshot` text,
  `disposition` text NOT NULL CHECK (`disposition` IN ('LINKED','IGNORED')),
  `reconciliation_state` text DEFAULT 'MATCHED' NOT NULL CHECK (`reconciliation_state` IN ('MATCHED','SCHEDULE_MISMATCH','UNSUPPORTED_RECURRENCE')),
  `acted_by_account_id` text REFERENCES `accounts`(`id`),
  `last_seen_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CHECK ((`disposition`='LINKED' AND `class_id` IS NOT NULL) OR (`disposition`='IGNORED' AND `class_id` IS NULL))
);
--> statement-breakpoint
CREATE INDEX `zoom_class_mappings_class_idx` ON `zoom_class_mappings` (`class_id`);
