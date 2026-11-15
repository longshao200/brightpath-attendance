CREATE TABLE "brightpath".account_preferences (
  account_id text PRIMARY KEY REFERENCES "brightpath".accounts(id) ON DELETE CASCADE,
  theme text NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
  updated_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "brightpath".account_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "brightpath".account_preferences FROM PUBLIC, anon, authenticated;
