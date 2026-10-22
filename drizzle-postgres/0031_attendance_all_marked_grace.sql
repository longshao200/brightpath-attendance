-- One-time ALL MARKED marker; no historical rows or QR deadlines are rewritten.
ALTER TABLE brightpath.attendance_sessions ADD COLUMN all_marked_at timestamptz;
