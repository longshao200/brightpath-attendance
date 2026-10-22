-- Nullable activation bounds preserve all existing scheduled QR behavior.
ALTER TABLE lesson_qr_credentials ADD COLUMN manual_activated_at text;
--> statement-breakpoint
ALTER TABLE lesson_qr_credentials ADD COLUMN manual_cutoff_at text;
