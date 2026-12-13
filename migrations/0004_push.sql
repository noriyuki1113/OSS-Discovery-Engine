-- Web Push subscriptions of the owner's devices (dashboard-owned: lives in D1, never pushed from Actions).
-- The VAPID key pair is stored in settings under 'secret_vapid' (settings named secret% are never listed by the API).
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT,                             -- e.g. "iPhone" (from the user agent, display only)
  created_at TEXT NOT NULL,
  last_success_at TEXT,
  last_error TEXT,
  failures INTEGER NOT NULL DEFAULT 0
);
