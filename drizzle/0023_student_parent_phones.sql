-- Separate nullable fields; never infer parent identity from legacy guardian data.
ALTER TABLE students ADD COLUMN father_phone text;
--> statement-breakpoint
ALTER TABLE students ADD COLUMN mother_phone text;
