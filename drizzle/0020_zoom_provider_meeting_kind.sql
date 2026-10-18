ALTER TABLE `zoom_booking_requests` ADD `provider_meeting_kind` text DEFAULT 'ONE_OFF' NOT NULL CHECK (`provider_meeting_kind` IN ('ONE_OFF', 'RECURRING'));
--> statement-breakpoint
DROP INDEX `zoom_booking_requests_provider_identity_unique`;
--> statement-breakpoint
CREATE UNIQUE INDEX `zoom_booking_requests_provider_identity_unique` ON `zoom_booking_requests` (`provider_account_key`,`provider_meeting_id`) WHERE `provider_meeting_id` IS NOT NULL AND `provider_meeting_kind` = 'ONE_OFF';
