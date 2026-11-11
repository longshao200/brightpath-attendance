-- Portal audience for authentication sessions (Phase 3B-2A).
-- Additive: existing rows and every INSERT that omits the column get 'LEGACY'.
-- A constant default makes ADD COLUMN metadata-only (no table rewrite).
-- The legacy Worker never reads or writes this column; the Shared API portals do.
ALTER TABLE brightpath.auth_sessions ADD COLUMN portal_audience text DEFAULT 'LEGACY' NOT NULL;
--> statement-breakpoint
ALTER TABLE brightpath.auth_sessions ADD CONSTRAINT auth_sessions_portal_audience_check CHECK (portal_audience IN ('LEGACY', 'TEACHER', 'ADMIN'));
