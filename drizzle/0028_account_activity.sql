CREATE TABLE account_activity (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  last_access_at text NOT NULL
);
