-- Preserve saved policies and all Teacher identities/references. Replacing only
-- this column avoids dropping/rebuilding the referenced teachers table.
ALTER TABLE teachers ADD COLUMN qr_expiry_minutes_new integer NOT NULL DEFAULT 0 CONSTRAINT teachers_qr_policy_check CHECK (qr_expiry_minutes_new IN (0,5,10,15,20,30));
--> statement-breakpoint
UPDATE teachers SET qr_expiry_minutes_new=qr_expiry_minutes;
--> statement-breakpoint
ALTER TABLE teachers DROP COLUMN qr_expiry_minutes;
--> statement-breakpoint
ALTER TABLE teachers RENAME COLUMN qr_expiry_minutes_new TO qr_expiry_minutes;
