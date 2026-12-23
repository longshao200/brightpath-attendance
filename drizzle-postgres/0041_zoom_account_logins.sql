-- Zoom account login details that the Main Admin shares with chosen Teachers.
-- Passwords are stored only as AES-GCM ciphertext. No foreign keys, so Teacher
-- permanent removal clears viewer rows itself and is never blocked by them.
CREATE TABLE brightpath.zoom_account_logins (
  provider_account_key text PRIMARY KEY CHECK (provider_account_key IN ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_4')),
  login_email text NOT NULL,
  password_ciphertext text NOT NULL,
  password_iv text NOT NULL,
  updated_by_account_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
--> statement-breakpoint
CREATE TABLE brightpath.zoom_account_login_viewers (
  provider_account_key text NOT NULL CHECK (provider_account_key IN ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_4')),
  teacher_id text NOT NULL,
  created_at text NOT NULL,
  PRIMARY KEY (provider_account_key, teacher_id)
);
--> statement-breakpoint
CREATE INDEX zoom_account_login_viewers_teacher_idx ON brightpath.zoom_account_login_viewers (teacher_id);
--> statement-breakpoint
ALTER TABLE brightpath.zoom_account_logins ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE brightpath.zoom_account_login_viewers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON brightpath.zoom_account_logins FROM anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON brightpath.zoom_account_login_viewers FROM anon, authenticated;
