-- Extend the existing provider account checks. Existing mappings and keys are preserved.
ALTER TABLE "brightpath"."zoom_class_mappings"
  DROP CONSTRAINT "zoom_class_mappings_provider_account_check",
  ADD CONSTRAINT "zoom_class_mappings_provider_account_check"
    CHECK ("provider_account_key" IN ('ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_2', 'ZOOM_ACCOUNT_3'));
--> statement-breakpoint
ALTER TABLE "brightpath"."zoom_booking_requests"
  DROP CONSTRAINT "zoom_booking_requests_provider_account_check",
  ADD CONSTRAINT "zoom_booking_requests_provider_account_check"
    CHECK ("provider_account_key" IS NULL OR "provider_account_key" IN ('ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_2', 'ZOOM_ACCOUNT_3'));
