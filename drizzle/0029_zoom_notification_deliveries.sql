CREATE TABLE IF NOT EXISTS zoom_notification_deliveries (
 delivery_key TEXT PRIMARY KEY, event_type TEXT NOT NULL CHECK(event_type IN ('pending','approved')),
 request_id TEXT NOT NULL, account_id TEXT NOT NULL, recipient TEXT NOT NULL, message_payload TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('SENDING','SENT','FAILED','UNCONFIRMED')),
 attempts INTEGER NOT NULL DEFAULT 1, provider_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
