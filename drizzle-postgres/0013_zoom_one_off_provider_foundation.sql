ALTER TABLE "brightpath"."zoom_booking_requests" ADD COLUMN "provider_meeting_id" text;
ALTER TABLE "brightpath"."zoom_booking_requests" DROP CONSTRAINT "zoom_booking_requests_provider_status_check";
ALTER TABLE "brightpath"."zoom_booking_requests" ADD CONSTRAINT "zoom_booking_requests_provider_status_check" CHECK ("provider_status" IN ('DISABLED','CREATING','BOOKED','PROVIDER_MISSING','FAILED','CANCELLED'));
CREATE UNIQUE INDEX "zoom_booking_requests_provider_identity_unique" ON "brightpath"."zoom_booking_requests" ("provider_account_key","provider_meeting_id") WHERE "provider_meeting_id" IS NOT NULL;
