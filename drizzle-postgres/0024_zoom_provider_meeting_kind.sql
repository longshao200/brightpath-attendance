ALTER TABLE brightpath.zoom_booking_requests ADD COLUMN provider_meeting_kind text NOT NULL DEFAULT 'ONE_OFF';
--> statement-breakpoint
ALTER TABLE brightpath.zoom_booking_requests ADD CONSTRAINT zoom_booking_requests_provider_meeting_kind_check CHECK (provider_meeting_kind IN ('ONE_OFF', 'RECURRING'));
--> statement-breakpoint
DROP INDEX brightpath.zoom_booking_requests_provider_identity_unique;
--> statement-breakpoint
CREATE UNIQUE INDEX zoom_booking_requests_provider_identity_unique ON brightpath.zoom_booking_requests (provider_account_key, provider_meeting_id) WHERE provider_meeting_id IS NOT NULL AND provider_meeting_kind = 'ONE_OFF';
