CREATE TABLE `zoom_class_mappings_account_scoped` (
  `provider_account_key` text NOT NULL CHECK (`provider_account_key` IN ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2')),
  `zoom_meeting_id` text NOT NULL,
  `class_id` text REFERENCES `classes`(`id`),
  `zoom_host_id` text,
  `zoom_topic_snapshot` text,
  `disposition` text NOT NULL CHECK (`disposition` IN ('LINKED','IGNORED')),
  `reconciliation_state` text DEFAULT 'MATCHED' NOT NULL CHECK (`reconciliation_state` IN ('MATCHED','SCHEDULE_MISMATCH','UNSUPPORTED_RECURRENCE','PROVIDER_MISSING')),
  `acted_by_account_id` text REFERENCES `accounts`(`id`),
  `last_seen_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (`provider_account_key`,`zoom_meeting_id`),
  CHECK ((`disposition`='LINKED' AND `class_id` IS NOT NULL) OR (`disposition`='IGNORED' AND `class_id` IS NULL))
);
--> statement-breakpoint
INSERT INTO `zoom_class_mappings_account_scoped` (`provider_account_key`,`zoom_meeting_id`,`class_id`,`zoom_host_id`,`zoom_topic_snapshot`,`disposition`,`reconciliation_state`,`acted_by_account_id`,`last_seen_at`,`created_at`,`updated_at`)
SELECT 'ZOOM_ACCOUNT_1',`zoom_meeting_id`,`class_id`,`zoom_host_id`,`zoom_topic_snapshot`,`disposition`,`reconciliation_state`,`acted_by_account_id`,`last_seen_at`,`created_at`,`updated_at` FROM `zoom_class_mappings`;
--> statement-breakpoint
DROP TABLE `zoom_class_mappings`;
--> statement-breakpoint
ALTER TABLE `zoom_class_mappings_account_scoped` RENAME TO `zoom_class_mappings`;
--> statement-breakpoint
CREATE INDEX `zoom_class_mappings_class_idx` ON `zoom_class_mappings` (`class_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `zoom_class_mappings_provider_identity_unique` ON `zoom_class_mappings` (`provider_account_key`,`zoom_meeting_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `zoom_class_mappings_linked_class_unique` ON `zoom_class_mappings` (`class_id`) WHERE `disposition`='LINKED';
--> statement-breakpoint
ALTER TABLE `zoom_booking_requests` ADD `provider_account_key` text CHECK (`provider_account_key` IS NULL OR `provider_account_key` IN ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'));
