-- Existing Teacher policies and active credential snapshots remain unchanged.
ALTER TABLE brightpath.teachers DROP CONSTRAINT teachers_qr_expiry_minutes_check;
--> statement-breakpoint
ALTER TABLE brightpath.teachers ALTER COLUMN qr_expiry_minutes SET DEFAULT 0;
--> statement-breakpoint
ALTER TABLE brightpath.teachers ADD CONSTRAINT teachers_qr_expiry_minutes_check CHECK (qr_expiry_minutes IN (0,5,10,15,20,30));
