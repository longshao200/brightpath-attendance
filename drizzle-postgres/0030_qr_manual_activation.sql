-- Nullable activation bounds preserve all existing scheduled QR behavior.
ALTER TABLE brightpath.lesson_qr_credentials ADD COLUMN manual_activated_at timestamptz;
--> statement-breakpoint
ALTER TABLE brightpath.lesson_qr_credentials ADD COLUMN manual_cutoff_at timestamptz;
