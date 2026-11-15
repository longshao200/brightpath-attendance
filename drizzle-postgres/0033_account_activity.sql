CREATE TABLE brightpath.account_activity (
  account_id text PRIMARY KEY REFERENCES brightpath.accounts(id) ON DELETE CASCADE,
  last_access_at timestamptz NOT NULL
);
ALTER TABLE brightpath.account_activity ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brightpath.account_activity FROM anon, authenticated;
