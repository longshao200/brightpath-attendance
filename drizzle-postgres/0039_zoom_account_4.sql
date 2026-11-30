-- Add ZOOM_ACCOUNT_4 (the new Zoom Account 2) as a separate provider identity.
-- ZOOM_ACCOUNT_2 stays valid as the legacy identity. Existing mappings and keys are preserved; no row is rewritten.
ALTER TABLE "brightpath"."zoom_class_mappings"
  DROP CONSTRAINT "zoom_class_mappings_provider_account_check",
  ADD CONSTRAINT "zoom_class_mappings_provider_account_check"
    CHECK ("provider_account_key" IN ('ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_2', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4'));
--> statement-breakpoint
ALTER TABLE "brightpath"."zoom_booking_requests"
  DROP CONSTRAINT "zoom_booking_requests_provider_account_check",
  ADD CONSTRAINT "zoom_booking_requests_provider_account_check"
    CHECK ("provider_account_key" IS NULL OR "provider_account_key" IN ('ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_2', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4'));
