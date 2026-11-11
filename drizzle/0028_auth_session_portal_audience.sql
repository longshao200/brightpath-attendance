-- Portal audience for authentication sessions (Phase 3B-2A).
-- Additive: existing rows and every INSERT that omits the column get 'LEGACY'.
-- The legacy Worker never reads or writes this column; the Shared API portals do.
ALTER TABLE `auth_sessions` ADD COLUMN `portal_audience` text DEFAULT 'LEGACY' NOT NULL CHECK (`portal_audience` IN ('LEGACY', 'TEACHER', 'ADMIN'));
