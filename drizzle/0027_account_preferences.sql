CREATE TABLE account_preferences (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  theme text NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
  updated_at text NOT NULL DEFAULT CURRENT_TIMESTAMP
);
